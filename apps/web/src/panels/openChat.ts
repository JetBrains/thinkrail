import { t } from "@thinkrail/locales/react";
import { messagesToRuntime } from "../chat/hydrate";
import { settleRefusedSend } from "../chat/refusedSend";
import {
	type CenterNavigationStamp,
	type ChatRequest,
	type LayoutOpenOptions,
	layoutOpenOptionsForNavigation,
	selectAttentionCenterTab,
	selectPromptMayQueue,
	toast,
	useAppStore,
} from "../store";
import {
	createSessionWithSkillBaseline,
	errorText,
	getSessionMessagesWithSkillBaseline,
	getTransport,
	wsErrorCode,
} from "../transport";
import { startProjectlessChat } from "./chatActions";

function sendPrompt(sessionId: string, text: string): void {
	const store = useAppStore.getState();
	const sentTurnId = selectPromptMayQueue(store, sessionId)
		? undefined
		: store.appendUserMessage(sessionId, text);
	const sentAt = performance.now();
	void getTransport()
		.request("session.prompt", { sessionId, text })
		.catch((err) => settleRefusedSend(sessionId, err, { text, sentAt, sentTurnId }));
}

/** One chat = one folder: a second conversation in a chat without a project is a new chat, not a tab. */
async function createSessionOrSiblingChat(
	workspaceId: string,
	prompt: string | undefined,
): Promise<Awaited<ReturnType<typeof createSessionWithSkillBaseline>> | null> {
	try {
		return await createSessionWithSkillBaseline({ workspaceId });
	} catch (err) {
		if (wsErrorCode(err) !== "CHAT_HAS_SESSION") throw err;
		await startProjectlessChat(prompt ? { text: prompt } : {});
		return null;
	}
}

/** Asks for the chat to be the next one on screen, unless a newer navigation already took it. */
function requestShownChat(
	workspaceId: string,
	sessionId: string | null,
	navigation: CenterNavigationStamp | null,
): ChatRequest | null {
	const store = useAppStore.getState();
	const { activate } = layoutOpenOptionsForNavigation(store, workspaceId, navigation);
	return activate === false ? null : store.requestChat(workspaceId, sessionId, navigation);
}

/** Where an answered request opens its chat: in front only while it still owns the screen, or its chat is the selected one. */
function answeredOptions(
	request: ChatRequest | null,
	workspaceId: string,
	navigation: CenterNavigationStamp | null,
): LayoutOpenOptions {
	const state = useAppStore.getState();
	const options = layoutOpenOptionsForNavigation(state, workspaceId, navigation);
	if (request === null) return options;
	const shown = state.chatRequest;
	const selected = selectAttentionCenterTab(state, workspaceId);
	const owner = shown ?? (selected?.kind === "chat" ? { ...selected, workspaceId } : null);
	const owns =
		shown === request ||
		(request.sessionId !== null &&
			owner?.workspaceId === workspaceId &&
			owner.sessionId === request.sessionId);
	return owns ? options : { ...options, activate: false };
}

export async function startChatInTab(
	workspaceId: string,
	{
		preferredGroupId,
		prompt,
		draft,
	}: { preferredGroupId?: string; prompt?: string; draft?: string } = {},
): Promise<void> {
	const navigation = useAppStore.getState().beginCenterNavigation(workspaceId, preferredGroupId);
	const request = requestShownChat(workspaceId, null, navigation);
	useAppStore.getState().beginChatStart(workspaceId);
	try {
		const created = await createSessionOrSiblingChat(workspaceId, prompt);
		if (!created) return;
		const {
			result: { sessionId, model, thinkingLevel },
			syncedTick,
		} = created;
		const store = useAppStore.getState();
		const options = answeredOptions(request, workspaceId, navigation);
		if (options.activate !== false) store.requestChat(workspaceId, sessionId, navigation);
		store.openChatSession(workspaceId, sessionId, model, thinkingLevel, syncedTick, options);
		if (prompt) sendPrompt(sessionId, prompt);
		else if (draft) store.setChatDraft(sessionId, draft);
	} catch {
		const state = useAppStore.getState();
		state.failChatRequest(request);
		if (
			layoutOpenOptionsForNavigation(state, workspaceId, navigation).activate !== false &&
			!state.removedWorkspaceIds[workspaceId]
		) {
			toast.error(t("panels.openChat.sessionCreateFailed"), t("panels.openChat.startFailed"));
		}
	} finally {
		useAppStore.getState().endChatStart(workspaceId);
	}
}

export async function openChatInTab(
	workspaceId: string,
	sessionId: string,
	requestedNavigation?: CenterNavigationStamp | null,
	background = false,
): Promise<void> {
	const initial = useAppStore.getState();
	const requestConnectionGeneration =
		initial.status === "connected" ? initial.connectionGeneration : null;
	if (
		initial.removedWorkspaceIds[workspaceId] ||
		initial.deletedSessionsByWorkspace[workspaceId]?.[sessionId]
	) {
		return;
	}
	const navigation =
		requestedNavigation === undefined
			? useAppStore.getState().beginCenterNavigation(workspaceId)
			: requestedNavigation;
	const request = background ? null : requestShownChat(workspaceId, sessionId, navigation);
	const store = useAppStore.getState();
	const routedOptions = layoutOpenOptionsForNavigation(store, workspaceId, navigation);
	const options: LayoutOpenOptions = background
		? { ...routedOptions, activate: false }
		: routedOptions;
	const tab = (store.tabsByWorkspace[workspaceId] ?? []).find(
		(candidate) => candidate.kind === "chat" && candidate.sessionId === sessionId,
	);
	if (tab) {
		store.openTab(tab, "keep", true, options);
		return;
	}
	if (
		store.sessions[sessionId] &&
		store.closedChatsByWorkspace[workspaceId]?.some((chat) => chat.sessionId === sessionId)
	) {
		store.reopenChat(workspaceId, sessionId, options);
		return;
	}
	store.beginChatStart(workspaceId);
	try {
		const {
			result: { summary, messages },
			syncedTick,
		} = await getSessionMessagesWithSkillBaseline({ sessionId, workspaceId });
		const current = useAppStore.getState();
		const answered = answeredOptions(request, workspaceId, navigation);
		const effectiveOptions: LayoutOpenOptions = background
			? { ...answered, activate: false }
			: answered;
		if (
			requestConnectionGeneration !== null &&
			current.connectionGeneration !== requestConnectionGeneration &&
			!current.removedWorkspaceIds[workspaceId] &&
			!current.deletedSessionsByWorkspace[workspaceId]?.[sessionId]
		) {
			const behind = effectiveOptions.activate === false;
			return openChatInTab(workspaceId, sessionId, navigation, behind);
		}
		current.hydrateSession(
			summary,
			messagesToRuntime(messages, summary.lastSettlement),
			true,
			summary.live ? undefined : syncedTick,
			effectiveOptions,
		);
		const settled = useAppStore.getState();
		const installed =
			settled.sessions[sessionId] !== undefined &&
			(settled.tabsByWorkspace[workspaceId] ?? []).some(
				(tab) => tab.kind === "chat" && tab.sessionId === sessionId,
			);
		if (
			!installed &&
			effectiveOptions.activate !== false &&
			!settled.removedWorkspaceIds[workspaceId] &&
			!settled.deletedSessionsByWorkspace[workspaceId]?.[sessionId]
		) {
			toast.error(t("panels.openChat.restoreFailed"), t("panels.openChat.openFailed"));
			settled.failChatRequest(request);
		}
	} catch (err) {
		const current = useAppStore.getState();
		current.failChatRequest(request);
		if (
			!background &&
			layoutOpenOptionsForNavigation(current, workspaceId, navigation).activate !== false &&
			!current.removedWorkspaceIds[workspaceId] &&
			!current.deletedSessionsByWorkspace[workspaceId]?.[sessionId]
		) {
			toast.error(errorText(err), t("panels.openChat.openFailed"));
		}
	} finally {
		useAppStore.getState().endChatStart(workspaceId);
	}
}

export async function promptWorkspaceChat(
	workspaceId: string,
	sessionId: string | null,
	text: string,
): Promise<void> {
	if (!sessionId) return startChatInTab(workspaceId, { prompt: text });
	await openChatInTab(workspaceId, sessionId);
	const runtime = useAppStore.getState().sessions[sessionId];
	if (!runtime) return;
	if (runtime.isStreaming) {
		await getTransport().request("session.followUp", { sessionId, text });
		return;
	}
	sendPrompt(sessionId, text);
}
