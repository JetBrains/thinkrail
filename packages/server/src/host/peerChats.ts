import type {
	PeerTaskDetails,
	PiEvent,
	SessionStateRecord,
	ThinkingLevel,
	WireModel,
	Workspace,
} from "@thinkrail/contracts";
import { PEER_TASK_CUSTOM_TYPE, sameModel } from "@thinkrail/contracts";
import {
	ensureSessionAttached,
	getSessionWorkspaceId,
	hasSession,
	listSettledModels,
	liveParentContext,
	livePeerChat,
	type PeerHost,
	type PeerReport,
	type PeerStart,
	type PeerTask,
	peerLastText,
	peerRunOutcome,
	peerStateOf,
	recordPeerReport,
	reportsOutcome,
	sendHostMessageToSession,
} from "../agent";
import { logger } from "../log";
import { getWorkspace } from "../workspaces";
import { ackSend } from "./ackSend";
import { startChatSession } from "./chatSession";
import { runObservation } from "./runAnalytics";

const log = logger("host");

/** How long starting or resuming a peer waits for its task to be refused before answering: a run takes longer. */
const PEER_TASK_ACK_MS = 1_500;

const NO_PROJECT =
	'Refused: relation "peer" needs a project, and this chat has none. Do not retry with it; use relation "worker" or "fork".';

const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

type Listener = (report: PeerReport) => void;

const listeners = new Map<string, Set<Listener>>();
const queued = new Map<string, PeerReport[]>();
const reportedQuestions = new Map<string, string>();

function workspaceOfSession(sessionId: string): Workspace | undefined {
	const workspaceId = getSessionWorkspaceId(sessionId);
	if (!workspaceId) return undefined;
	try {
		return getWorkspace(workspaceId);
	} catch {
		return undefined;
	}
}

async function wireModel(
	ref: { provider: string; id: string } | undefined,
): Promise<WireModel | undefined> {
	if (!ref) return undefined;
	return (await listSettledModels()).find((model) => sameModel(model, ref));
}

function thinkingLevelOf(value: string | undefined): ThinkingLevel | undefined {
	return THINKING_LEVELS.find((level) => level === value);
}

function hand(spawnerSessionId: string, report: PeerReport): boolean {
	const subscribed = listeners.get(spawnerSessionId);
	if (!subscribed || subscribed.size === 0) return false;
	for (const listener of subscribed) listener(report);
	return true;
}

async function deliver(workspaceId: string, spawnerSessionId: string, report: PeerReport) {
	recordPeerReport(report.peerSessionId, report.outcome, report.text);
	if (hand(spawnerSessionId, report)) return;
	queued.set(spawnerSessionId, [...(queued.get(spawnerSessionId) ?? []), report]);
	if (hasSession(spawnerSessionId)) return;
	try {
		await ensureSessionAttached(
			spawnerSessionId,
			workspaceId,
			getWorkspace(workspaceId).worktreePath,
		);
	} catch (error) {
		log.warn(`peer report could not reattach its spawner ${spawnerSessionId}`, error);
	}
}

async function sendTask(
	peerSessionId: string,
	text: string,
	details: PeerTaskDetails,
): Promise<void> {
	await ackSend(
		runObservation.send(peerSessionId, "internal", (stage) =>
			sendHostMessageToSession(peerSessionId, PEER_TASK_CUSTOM_TYPE, text, details, { stage }),
		),
		PEER_TASK_ACK_MS,
	);
}

async function start(request: PeerStart): Promise<{ sessionId: string; title: string }> {
	const workspace = workspaceOfSession(request.spawnerSessionId);
	if (!workspace)
		throw new Error("This chat cannot start a peer right now; try again once it has loaded.");
	if (workspace.kind === "chat") throw new Error(NO_PROJECT);
	const spawner = liveParentContext(request.spawnerSessionId);
	const model = await wireModel(request.model ?? spawner?.model);
	const thinkingLevel = thinkingLevelOf(request.thinkingLevel) ?? spawner?.thinkingLevel;
	const created = await startChatSession(
		workspace,
		{ ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) },
		{
			peer: {
				link: {
					spawnerSessionId: request.spawnerSessionId,
					roleName: request.roleName,
					notify: request.notify,
					profile: request.profile,
				},
				title: request.title,
			},
		},
	);
	await sendTask(created.sessionId, request.brief, {
		spawnerSessionId: request.spawnerSessionId,
		...(request.spawnerTitle ? { spawnerTitle: request.spawnerTitle } : {}),
		roleName: request.roleName,
		task: request.task,
	});
	return { sessionId: created.sessionId, title: request.title };
}

async function status(spawnerSessionId: string, peerSessionId: string) {
	const workspace = workspaceOfSession(spawnerSessionId);
	if (!workspace) return undefined;
	if (!hasSession(peerSessionId)) {
		const attached = await ensureSessionAttached(
			peerSessionId,
			workspace.id,
			workspace.worktreePath,
		).catch(() => false);
		if (!attached) return undefined;
	}
	const peer = livePeerChat(peerSessionId);
	if (
		!peer ||
		peer.workspaceId !== workspace.id ||
		peer.link.spawnerSessionId !== spawnerSessionId ||
		peer.peerOf.orphaned
	)
		return undefined;
	const lastText = peerLastText(peerSessionId);
	return {
		sessionId: peerSessionId,
		roleName: peer.link.roleName,
		title: peer.title,
		state: peerStateOf(peer.state),
		notify: peer.peerOf.notify,
		...(lastText ? { lastText } : {}),
	};
}

async function send(
	spawnerSessionId: string,
	peerSessionId: string,
	task: PeerTask,
): Promise<{ queued: boolean }> {
	const current = await status(spawnerSessionId, peerSessionId);
	if (!current) throw new Error(`Unknown peer chat ${peerSessionId}.`);
	await sendTask(peerSessionId, task.text, {
		spawnerSessionId,
		...(task.spawnerTitle ? { spawnerTitle: task.spawnerTitle } : {}),
		roleName: current.roleName,
		task: task.task,
	});
	return { queued: current.state !== "idle" };
}

function onOutcome(spawnerSessionId: string, listener: Listener): () => void {
	let subscribed = listeners.get(spawnerSessionId);
	if (!subscribed) {
		subscribed = new Set();
		listeners.set(spawnerSessionId, subscribed);
	}
	subscribed.add(listener);
	setTimeout(() => {
		const held = queued.get(spawnerSessionId);
		if (!held || !subscribed.has(listener)) return;
		queued.delete(spawnerSessionId);
		for (const report of held) listener(report);
	}, 0);
	return () => {
		subscribed.delete(listener);
		if (subscribed.size === 0 && listeners.get(spawnerSessionId) === subscribed)
			listeners.delete(spawnerSessionId);
	};
}

export const peerChatHost: PeerHost = { start, send, status, onOutcome };

export function observePeerEvent(sessionId: string, event: PiEvent): void {
	if (event.type !== "agent_settled") return;
	const peer = livePeerChat(sessionId);
	const run = peer ? peerRunOutcome(sessionId) : undefined;
	if (!peer || !run || peer.peerOf.orphaned) return;
	if (!reportsOutcome(peer.peerOf.notify, run.outcome)) return;
	void deliver(peer.workspaceId, peer.link.spawnerSessionId, {
		peerSessionId: sessionId,
		roleName: peer.link.roleName,
		title: peer.title,
		outcome: run.outcome,
		text: run.text,
		wakes: run.outcome !== "stopped",
	});
}

export function observePeerState(record: SessionStateRecord): void {
	const link = record.peerOf;
	const input = record.state.needsInput;
	if (!link || !input) {
		reportedQuestions.delete(record.sessionId);
		return;
	}
	if (reportedQuestions.get(record.sessionId) === input.interactionId) return;
	reportedQuestions.set(record.sessionId, input.interactionId);
	if (link.orphaned || !reportsOutcome(link.notify, "needs-user")) return;
	void deliver(record.workspaceId, link.spawnerSessionId, {
		peerSessionId: record.sessionId,
		roleName: link.roleName,
		title: record.title ?? "",
		outcome: "needs-user",
		text: "",
		wakes: false,
	});
}

export function resetPeerChatsForTests(): void {
	listeners.clear();
	queued.clear();
	reportedQuestions.clear();
}
