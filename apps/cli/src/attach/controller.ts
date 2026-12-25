import type {
	Project,
	SessionDeletedPayload,
	SessionEventPayload,
	SessionStateRecord,
	SessionSummary,
	Workspace,
} from "@thinkrail/contracts";
import { WS_CHANNELS } from "@thinkrail/contracts";
import {
	type AnswerChoice,
	type AttachState,
	answerQuestion,
	attachedSessionId,
	attachedVerb,
	EMPTY_TRANSCRIPT,
	flowResult,
	initialState,
	type QuestionFlow,
	type Screen,
	type SendNotice,
	sendNoticesOf,
	setTyping,
	syncFlow,
	toggleTick,
	withEvent,
	withoutChat,
	withoutWorkspace,
	withRecord,
	withSendNotices,
} from "./model";
import { type WireClient, WireRequestError, WireTimeoutError } from "./wire";

/** The attach client without its terminal: what the TUI shows and the gestures it can make. */
export interface AttachController {
	readonly state: AttachState;
	subscribe(listener: (state: AttachState) => void): () => void;
	openProject(projectId: string): Promise<void>;
	openWorkspace(workspaceId: string): Promise<void>;
	openChat(sessionId: string): Promise<void>;
	newChat(): Promise<void>;
	back(): void;
	/**
	 * Prompts the attached chat, or steers it while it works.
	 * False when the text was not taken: the caller gives it back.
	 */
	send(text: string): Promise<boolean>;
	/** Answers the question whose own answer is being typed; false as for `send`. */
	answerOther(text: string): Promise<boolean>;
	/** Answers the current question with an option (a multi-select question ticks it instead). */
	chooseOption(index: number): Promise<void>;
	/** Answers a multi-select question with the ticked options. */
	finishTicked(): Promise<void>;
	/** Starts or stops typing the current question's own answer. */
	typeOther(typing: boolean): void;
	close(): void;
}

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const sendFailure = (error: unknown): string => {
	if (!(error instanceof WireTimeoutError)) return messageOf(error);
	return error.reached
		? "No answer from the host. Your message may still run: check the chat before you send it again."
		: "Not sent: the host could not be reached.";
};

const CHAT_DELETED = "This chat was deleted.";
const STILL_READING = "Not sent: the chat is still loading. Press Enter again when it is there.";

const isRecord = (value: unknown): value is SessionStateRecord =>
	typeof (value as SessionStateRecord | null)?.sessionId === "string" &&
	typeof (value as SessionStateRecord).state === "object";

const isDeletedSession = (value: unknown): value is SessionDeletedPayload =>
	typeof (value as SessionDeletedPayload | null)?.sessionId === "string";

const isRemovedWorkspace = (value: unknown): value is { projectId: string; id: string } =>
	typeof (value as { id?: unknown } | null)?.id === "string";

const isProject = (value: unknown): value is Project =>
	typeof (value as Project | null)?.id === "string" && typeof (value as Project).name === "string";

export function createAttachController(wire: WireClient, host: string): AttachController {
	let state = initialState(host);
	let generation = 0;
	let listing = 0;
	let creating: number | null = null;
	const listeners = new Set<(state: AttachState) => void>();

	const set = (next: AttachState): void => {
		if (next === state) return;
		state = next;
		for (const listener of listeners) listener(state);
	};

	const fail = (error: unknown): void => set({ ...state, notice: messageOf(error) });

	async function guarded<T>(work: Promise<T>, apply: (value: T) => AttachState): Promise<void> {
		const asked = generation;
		try {
			const value = await work;
			if (asked === generation) set(apply(value));
		} catch (error) {
			if (asked === generation) fail(error);
		}
	}

	const go = (screen: Screen, extra: Partial<AttachState> = {}): void => {
		generation += 1;
		set({ ...state, screen, notice: null, ...extra });
	};

	/** Shows a list, unless a newer one was asked for meanwhile: that one knows of what was deleted since. */
	function loadList<T>(work: Promise<T>, apply: (value: T) => AttachState): Promise<void> {
		listing += 1;
		const asked = listing;
		return guarded(work, (value) => (asked === listing ? apply(value) : state));
	}

	const loadWorkspaces = (project: Project) =>
		loadList(wire.request("workspace.list", { projectId: project.id }), (workspaces) => ({
			...state,
			workspaces,
		}));

	const loadChats = (workspace: Workspace) =>
		loadList(wire.request("session.list", { workspaceId: workspace.id }), (chats) => ({
			...state,
			chats,
		}));

	const stillReading = (sessionId: string): SendNotice[] =>
		sendNoticesOf(state, sessionId).filter(({ text }) => text === STILL_READING);

	/** Starts a submission; the result ends it, and drops only the notices it was sent after. */
	function submission(sessionId: string, by: SendNotice["by"]): (failure: string | null) => void {
		const superseded = sendNoticesOf(state, sessionId).filter(
			(notice) => by === "message" || notice.by === by,
		);
		return (failure) =>
			set(
				withSendNotices(
					state,
					sessionId,
					superseded,
					failure === null ? null : { by, text: failure },
				),
			);
	}

	function refuseUnread(sessionId: string, by: SendNotice["by"]): false {
		const added = { by, text: STILL_READING };
		set(withSendNotices(state, sessionId, stillReading(sessionId), added));
		return false;
	}

	function hydrate(summary: SessionSummary, messages: AttachState["transcript"]["messages"]) {
		const screen = state.screen;
		const { sessionId } = summary;
		const loaded = { ...state, transcript: { messages, streaming: null }, hydrated: true };
		const next = withSendNotices(loaded, sessionId, stillReading(sessionId));
		if (!summary.state || screen.kind !== "chat") return syncFlow(next);
		const known = state.states.get(sessionId);
		return withRecord(next, {
			...known,
			sessionId,
			workspaceId: screen.workspace.id,
			projectId: screen.project.id,
			state: summary.state,
		});
	}

	const loadChat = (workspaceId: string, sessionId: string) =>
		guarded(wire.request("session.getMessages", { sessionId, workspaceId }), (reply) =>
			hydrate(reply.summary, reply.messages),
		);

	async function refresh(): Promise<void> {
		try {
			const records = await wire.request("session.stateList", {});
			set(syncFlow({ ...state, states: new Map(records.map((r) => [r.sessionId, r])) }));
		} catch (error) {
			fail(error);
		}
		const { screen } = state;
		if (screen.kind === "workspaces") await loadWorkspaces(screen.project);
		else if (screen.kind === "chats") await loadChats(screen.workspace);
		else if (screen.kind === "chat") {
			set({ ...state, transcript: EMPTY_TRANSCRIPT, hydrated: false });
			await loadChat(screen.workspace.id, screen.sessionId);
		}
	}

	wire.onStatus((status) => {
		if (status.kind === "open") {
			set({
				...state,
				connection: "open",
				projects: status.welcome.projects.filter((project) => !project.closed),
			});
			void refresh();
		} else if (status.kind === "closed") {
			set({ ...state, connection: "closed", notice: status.final ? status.reason : state.notice });
		} else set({ ...state, connection: "connecting" });
	});

	function leaveChat(notice: string | null = null): void {
		const { screen } = state;
		if (screen.kind !== "chat") return;
		go(
			{ kind: "chats", project: screen.project, workspace: screen.workspace },
			{ transcript: EMPTY_TRANSCRIPT, hydrated: false, flow: null, notice },
		);
		void loadChats(screen.workspace);
	}

	function leaveWorkspace(notice: string | null = null): void {
		const { screen } = state;
		if (screen.kind !== "chats" && screen.kind !== "chat") return;
		go(
			{ kind: "workspaces", project: screen.project },
			{ transcript: EMPTY_TRANSCRIPT, hydrated: false, flow: null, notice },
		);
		void loadWorkspaces(screen.project);
	}

	function sessionDeleted({ sessionId, workspaceId }: SessionDeletedPayload): void {
		const { screen } = state;
		set(withoutChat(state, sessionId));
		if (screen.kind === "chat" && screen.sessionId === sessionId) leaveChat(CHAT_DELETED);
		else if (screen.kind === "chats" && screen.workspace.id === workspaceId) {
			void loadChats(screen.workspace);
		}
	}

	function workspaceRemoved({ projectId, id }: { projectId: string; id: string }): void {
		const { screen } = state;
		set(withoutWorkspace(state, id));
		if ((screen.kind === "chats" || screen.kind === "chat") && screen.workspace.id === id) {
			leaveWorkspace(
				screen.workspace.kind === "chat" ? CHAT_DELETED : "This workspace was removed.",
			);
		} else if (screen.kind === "workspaces" && screen.project.id === projectId) {
			void loadWorkspaces(screen.project);
		}
	}

	wire.onPush((channel, data) => {
		const { screen } = state;
		if (channel === WS_CHANNELS.sessionState && isRecord(data)) set(withRecord(state, data));
		else if (channel === WS_CHANNELS.projectUpdated && isProject(data)) {
			const others = state.projects.filter((project) => project.id !== data.id);
			set({ ...state, projects: data.closed ? others : [...others, data] });
		} else if (channel === WS_CHANNELS.piEvent) {
			const payload = data as SessionEventPayload;
			if (typeof payload?.sessionId === "string" && payload.event) {
				set(withEvent(state, payload.sessionId, payload.event));
			}
		} else if (channel === WS_CHANNELS.sessionDeleted && isDeletedSession(data)) {
			sessionDeleted(data);
		} else if (channel === WS_CHANNELS.workspaceRemoved && isRemovedWorkspace(data)) {
			workspaceRemoved(data);
		} else if (
			channel === WS_CHANNELS.sessionCreated &&
			screen.kind === "chats" &&
			(data as { workspaceId?: unknown } | null)?.workspaceId === screen.workspace.id
		) {
			void loadChats(screen.workspace);
		} else if (
			(channel === WS_CHANNELS.workspaceCreated || channel === WS_CHANNELS.workspaceUpdated) &&
			screen.kind === "workspaces" &&
			(data as { projectId?: unknown } | null)?.projectId === screen.project.id
		) {
			void loadWorkspaces(screen.project);
		}
	});

	const setFlow = (flow: QuestionFlow | null): void => set({ ...state, flow });

	async function openChat(sessionId: string, workspace?: Workspace): Promise<void> {
		const { screen } = state;
		if (screen.kind !== "chats") return;
		const elsewhere = workspace && workspace.id !== screen.workspace.id;
		const home = workspace ?? screen.workspace;
		go(
			{ kind: "chat", project: screen.project, workspace: home, sessionId },
			{
				transcript: EMPTY_TRANSCRIPT,
				hydrated: false,
				flow: null,
				...(elsewhere ? { chats: [] } : {}),
			},
		);
		await loadChat(home.id, sessionId);
	}

	/** One chat in the workspace; a projectless chat holds only one, so there a new one beside it. */
	async function createChat(
		workspace: Workspace,
	): Promise<{ sessionId: string; workspace: Workspace }> {
		try {
			const { sessionId } = await wire.request("session.create", { workspaceId: workspace.id });
			return { sessionId, workspace };
		} catch (error) {
			if (!(error instanceof WireRequestError) || error.code !== "CHAT_HAS_SESSION") throw error;
			return wire.request("chat.create", {});
		}
	}

	async function answer(choice: AnswerChoice): Promise<boolean> {
		const sessionId = attachedSessionId(state);
		const asked = state.flow;
		if (!asked || asked.sent || !sessionId) return false;
		if (!state.hydrated) return refuseUnread(sessionId, "answer");
		const flow = answerQuestion(asked, choice);
		const result = flowResult(flow);
		if (!result) {
			setFlow(flow);
			return true;
		}
		const settle = submission(sessionId, "answer");
		const sent = { ...flow, sent: true };
		setFlow(sent);
		try {
			await wire.request("session.respondToTool", {
				sessionId,
				toolCallId: flow.pending.toolCallId,
				response: result,
			});
			settle(null);
			return true;
		} catch (error) {
			if (state.flow === sent) setFlow(asked);
			settle(sendFailure(error));
			return false;
		}
	}

	return {
		get state() {
			return state;
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async openProject(projectId) {
			const project = state.projects.find((candidate) => candidate.id === projectId);
			if (!project) return;
			go({ kind: "workspaces", project }, { workspaces: [] });
			await loadWorkspaces(project);
		},
		async openWorkspace(workspaceId) {
			const { screen } = state;
			const workspace = state.workspaces.find((candidate) => candidate.id === workspaceId);
			if (screen.kind !== "workspaces" || !workspace) return;
			go({ kind: "chats", project: screen.project, workspace }, { chats: [] });
			await loadChats(workspace);
		},
		openChat: (sessionId) => openChat(sessionId),
		async newChat() {
			const { screen } = state;
			if (screen.kind !== "chats" || creating === generation) return;
			const asked = generation;
			creating = asked;
			try {
				const { sessionId, workspace } = await createChat(screen.workspace);
				if (asked === generation) await openChat(sessionId, workspace);
			} catch (error) {
				if (asked === generation) fail(error);
			} finally {
				if (creating === asked) creating = null;
			}
		},
		back() {
			const { screen } = state;
			if (screen.kind === "chat") leaveChat();
			else if (screen.kind === "chats") leaveWorkspace();
			else if (screen.kind === "workspaces") go({ kind: "projects" });
		},
		async send(text) {
			const sessionId = attachedSessionId(state);
			const message = text.trim();
			if (!sessionId || !message) return false;
			if (!state.hydrated) return refuseUnread(sessionId, "message");
			const method = attachedVerb(state) === "steer" ? "session.steer" : "session.prompt";
			const settle = submission(sessionId, "message");
			const { notice } = state;
			try {
				await wire.request(method, { sessionId, text: message });
				settle(null);
				if (attachedSessionId(state) === sessionId && state.notice === notice) {
					set({ ...state, notice: null });
				}
				return true;
			} catch (error) {
				settle(sendFailure(error));
				return false;
			}
		},
		async answerOther(text) {
			return state.flow?.typing ? answer({ kind: "other", text }) : false;
		},
		async chooseOption(index) {
			const { flow } = state;
			const question = flow?.pending.questions[flow.index];
			if (!flow || !question) return;
			if (question.multiSelect) setFlow(toggleTick(flow, index));
			else await answer({ kind: "option", index });
		},
		async finishTicked() {
			await answer({ kind: "ticked" });
		},
		typeOther(typing) {
			if (state.flow && !state.flow.sent) setFlow(setTyping(state.flow, typing));
		},
		close() {
			wire.close();
		},
	};
}
