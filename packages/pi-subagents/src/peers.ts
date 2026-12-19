import type { NodeProfile } from "./profile";

export const PEER_REPORT_MESSAGE = "peer-report";
export const MAX_PEER_REPORT_CHARS = 10_000;

export type PeerNotify = "auto" | "stuck" | "off";
export const PEER_NOTIFY_POLICIES: readonly PeerNotify[] = ["auto", "stuck", "off"];

export type PeerOutcome =
	| "completed"
	| "failed"
	| "length"
	| "interrupted"
	| "stopped"
	| "needs-user";

export type PeerState = "working" | "needs-you" | "idle";

/** A peer chat the embedder creates: a visible chat linked to its spawner, its rights frozen in `profile`. */
export interface PeerStart {
	spawnerSessionId: string;
	spawnerTitle?: string;
	roleName: string;
	title: string;
	task: string;
	/** The first message's text, which opens the peer's first run. */
	brief: string;
	profile: NodeProfile;
	notify: PeerNotify;
	model?: { provider: string; id: string };
	thinkingLevel?: string;
}

export interface PeerTask {
	task: string;
	text: string;
	spawnerTitle?: string;
}

export interface PeerStatus {
	sessionId: string;
	roleName: string;
	title: string;
	state: PeerState;
	notify: PeerNotify;
	lastText?: string;
}

export interface PeerReport {
	peerSessionId: string;
	roleName: string;
	title: string;
	outcome: PeerOutcome;
	text: string;
	/** false for an outcome shown without waking the spawner (a user Stop). */
	wakes: boolean;
}

export type PeerReportDetails = Omit<PeerReport, "text" | "wakes"> & {
	delivery?: "wake" | "run" | "appended";
};

/** The embedder's side of peer chats; without it `relation: "peer"` is refused. */
export interface PeerHost {
	start(request: PeerStart): Promise<{ sessionId: string; title: string }>;
	send(
		spawnerSessionId: string,
		peerSessionId: string,
		task: PeerTask,
	): Promise<{ queued: boolean }>;
	status(spawnerSessionId: string, peerSessionId: string): Promise<PeerStatus | undefined>;
	onOutcome(spawnerSessionId: string, listener: (report: PeerReport) => void): () => void;
}

/** Set for the owner of a peer chat: its frozen rights and the chat that started it. */
export interface PeerNode {
	spawnerSessionId: string;
	roleName: string;
	profile: NodeProfile;
}

const TITLE_LIMIT = 60;

export function peerTitle(roleName: string, task: string): string {
	const head = task.split("\n").find((line) => line.trim() !== "") ?? "";
	const flat = head.replace(/\s+/g, " ").trim();
	const short = flat.length > TITLE_LIMIT ? `${flat.slice(0, TITLE_LIMIT - 1).trimEnd()}…` : flat;
	const role = roleName.charAt(0).toUpperCase() + roleName.slice(1);
	return short ? `${role}: ${short}` : role;
}

function from(spawnerTitle: string | undefined): string {
	return spawnerTitle ? `"${spawnerTitle}"` : "the chat that started you";
}

export function peerTaskText(spawnerTitle: string | undefined, task: string): string {
	return `Task from ${from(spawnerTitle)}:\n\n${task}`;
}

export function peerBrief(
	spawnerTitle: string | undefined,
	roleName: string,
	task: string,
	rolePrompt: string,
): string {
	return `${peerTaskText(spawnerTitle, task)}

You are a peer chat: a visible chat in the user's workspace that ${from(spawnerTitle)} started as its "${roleName}". The user can read this chat and write to you here; answer them as in any chat. The final message of each run is reported back to the chat that started you, so make it self-contained.

## Your role: ${roleName}

${rolePrompt.trim()}`;
}

const OUTCOME_TEXT: Readonly<Record<PeerOutcome, string>> = {
	completed: "finished its run",
	failed: "failed",
	length: "stopped at its output limit",
	interrupted: "was cut off",
	stopped: "was stopped by the user",
	"needs-user": "is waiting for the user",
};

function bounded(text: string): string {
	return text.length > MAX_PEER_REPORT_CHARS
		? `${text.slice(0, MAX_PEER_REPORT_CHARS)}\n[truncated]`
		: text;
}

export function peerReportText(report: PeerReport): string {
	const body = report.text.trim() ? `\n\n${bounded(report.text.trim())}` : "";
	const next =
		report.outcome === "needs-user"
			? "\n\nThe user answers it in that chat; you need not act."
			: `\n\nSend it more work with Agent({ resume: "${report.peerSessionId}", task }).`;
	return `Peer chat "${report.title}" ("${report.roleName}", ${report.peerSessionId}) ${OUTCOME_TEXT[report.outcome]}:${body}${next}`;
}

const STATE_TEXT: Readonly<Record<PeerState, string>> = {
	working: "is working",
	"needs-you": "is waiting for the user",
	idle: "is idle",
};

export function peerStatusText(status: PeerStatus): string {
	const last = status.lastText?.trim();
	return `Peer chat "${status.title}" ("${status.roleName}", ${status.sessionId}) ${STATE_TEXT[status.state]}; it reports to you with notify "${status.notify}".${last ? `\n\nIts last message:\n\n${bounded(last)}` : ""}`;
}
