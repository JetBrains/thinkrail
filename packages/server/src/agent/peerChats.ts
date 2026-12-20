import type { ExtensionFactory, SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	type AgentSettlement,
	isPeerNotify,
	isSessionWorking,
	type PeerLink,
	type PeerNotify,
	type PeerOutcome,
	type PeerState,
	type SessionState,
} from "@thinkrail/contracts";
import {
	ANSWER_SUBAGENT_TOOL,
	ASK_TOOLS,
	BACKGROUND_COMMAND_TOOL,
	type Ceiling,
	isNodeProfile,
	type NodeProfile,
	READ_ONLY_TOOLS,
	SUBAGENT_TOOLS,
} from "pi-subagents";

export const PEER_LINK_ENTRY = "thinkrail/peer-link";

export interface PeerLinkRecord {
	spawnerSessionId: string;
	roleName: string;
	notify: PeerNotify;
	profile: NodeProfile;
	orphaned?: true;
}

const ACCESS: readonly NodeProfile["access"][] = ["read-only", "verify", "isolated", "edit"];
const ASK: readonly NodeProfile["ask"][] = ["none", "parent", "user"];

function lower<T>(levels: readonly T[], a: T, b: T): T {
	return levels.indexOf(a) <= levels.indexOf(b) ? a : b;
}

const LOCKED_PROFILE: NodeProfile = Object.freeze({
	relation: "worker",
	access: "read-only",
	ask: "none",
	spawn: Object.freeze({ depth: 0, agents: Object.freeze([]) }),
	backgroundCommands: false,
	budget: Object.freeze({}),
	depth: 1,
});

/** The latest link in a transcript; a malformed one keeps the chat a peer with the narrowest rights. */
export function readPeerLink(entries: readonly SessionEntry[]): PeerLinkRecord | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== PEER_LINK_ENTRY) continue;
		const data: unknown = entry.data;
		const record = typeof data === "object" && data !== null ? data : {};
		const spawner: unknown = Reflect.get(record, "spawnerSessionId");
		const roleName: unknown = Reflect.get(record, "roleName");
		const notify: unknown = Reflect.get(record, "notify");
		const profile: unknown = Reflect.get(record, "profile");
		const orphaned = Reflect.get(record, "orphaned") === true;
		const valid =
			typeof spawner === "string" &&
			typeof roleName === "string" &&
			isPeerNotify(notify) &&
			isNodeProfile(profile);
		return {
			spawnerSessionId: typeof spawner === "string" ? spawner : "",
			roleName: typeof roleName === "string" ? roleName : "peer",
			notify: valid && !orphaned ? notify : "off",
			profile: valid ? profile : LOCKED_PROFILE,
			...(orphaned || !valid ? { orphaned: true as const } : {}),
		};
	}
	return undefined;
}

export function peerCeiling(profile: NodeProfile, ceiling: Ceiling): NodeProfile {
	const capped = lower(ACCESS, profile.access, ceiling.access);
	const access = capped === "isolated" ? "verify" : capped;
	return Object.freeze({
		...profile,
		access,
		ask: lower(ASK, profile.ask, ceiling.ask ?? "user"),
		spawn: Object.freeze({
			depth: Math.max(0, Math.min(profile.spawn.depth, ceiling.depth - profile.depth)),
			agents: profile.spawn.agents,
		}),
		backgroundCommands:
			profile.backgroundCommands && ceiling.backgroundCommands && access === "edit",
	});
}

export function wirePeerLink(record: PeerLinkRecord, effective: NodeProfile): PeerLink {
	return {
		spawnerSessionId: record.spawnerSessionId,
		roleName: record.roleName,
		notify: record.orphaned ? "off" : record.notify,
		access: effective.access,
		...(record.orphaned ? { orphaned: true as const } : {}),
	};
}

const PEER_META_TOOLS = ["set_title", "workspace_status", "present_files"];

export function peerAllowsTool(
	name: string,
	effective: NodeProfile,
	interactive: ReadonlySet<string>,
	readOnlyTools: readonly string[],
): boolean {
	if (SUBAGENT_TOOLS.some((tool) => tool === name) || name === ANSWER_SUBAGENT_TOOL)
		return effective.spawn.depth > 0;
	if (name === ASK_TOOLS.parent) return effective.ask === "parent";
	if (name === ASK_TOOLS.user) return false;
	if (interactive.has(name)) return effective.ask === "user";
	if (name === BACKGROUND_COMMAND_TOOL) return effective.backgroundCommands;
	if (effective.access === "edit") return true;
	return (
		READ_ONLY_TOOLS.some((tool) => tool === name) ||
		readOnlyTools.includes(name) ||
		PEER_META_TOOLS.includes(name) ||
		name === "bash"
	);
}

export function peerToolGuard(
	allows: (sessionId: string, toolName: string) => boolean,
): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", (event, ctx) =>
			allows(ctx.sessionManager.getSessionId(), event.toolName)
				? undefined
				: {
						block: true,
						reason: `Blocked: this peer chat's rights do not include ${event.toolName}. Do not retry; use the tools you have or ask in this chat.`,
					},
		);
	};
}

export function peerOutcome(
	settlement: AgentSettlement | null | undefined,
	budgetStopped: boolean,
): PeerOutcome {
	switch (settlement?.stopReason) {
		case "error":
			return "failed";
		case "length":
			return "length";
		case "aborted":
			return budgetStopped ? "interrupted" : "stopped";
		default:
			return "completed";
	}
}

export function reportsOutcome(notify: PeerNotify, outcome: PeerOutcome): boolean {
	if (notify === "off") return false;
	if (notify === "auto") return true;
	return (
		outcome === "failed" ||
		outcome === "length" ||
		outcome === "interrupted" ||
		outcome === "needs-user"
	);
}

export function peerStateOf(state: SessionState | undefined): PeerState {
	if (state?.needsInput) return "needs-you";
	return state && isSessionWorking(state) ? "working" : "idle";
}

const PEER_TURN_WRAP_UP =
	"You have reached the turn limit of the task the chat that started you sent. Stop calling tools now and reply with your final result: summarize what you completed, what remains, and any findings.";

export function peerTurnBudget(
	turns: number,
	steer: (text: string) => void,
	stop: () => void,
): { turnEnd(continues: boolean): void; turnStart(): void } {
	let taken = 0;
	let steered = false;
	return {
		turnEnd(continues) {
			taken++;
			if (taken >= turns && continues && !steered) {
				steered = true;
				steer(PEER_TURN_WRAP_UP);
			}
		},
		turnStart() {
			if (taken > turns) stop();
		},
	};
}

interface IndexedPeer {
	sessionId: string;
	spawnerSessionId: string;
	roleName: string;
	notify: PeerNotify;
}

const peerIndex = new Map<string, Map<string, IndexedPeer>>();
const indexedWorkspaces = new Set<string>();
const lastReports = new Map<string, { outcome: PeerOutcome; text: string; at: number }>();

export function notePeer(
	workspaceId: string,
	peerSessionId: string,
	link: PeerLinkRecord | undefined,
): void {
	if (!link) return;
	let peers = peerIndex.get(workspaceId);
	if (!peers) {
		peers = new Map();
		peerIndex.set(workspaceId, peers);
	}
	peers.set(peerSessionId, {
		sessionId: peerSessionId,
		spawnerSessionId: link.spawnerSessionId,
		roleName: link.roleName,
		notify: link.orphaned ? "off" : link.notify,
	});
}

export function forgetPeer(workspaceId: string, peerSessionId: string): void {
	peerIndex.get(workspaceId)?.delete(peerSessionId);
	lastReports.delete(peerSessionId);
}

export function forgetWorkspacePeers(workspaceId: string): void {
	for (const peerSessionId of peerIndex.get(workspaceId)?.keys() ?? [])
		lastReports.delete(peerSessionId);
	peerIndex.delete(workspaceId);
	indexedWorkspaces.delete(workspaceId);
}

export function markPeersIndexed(workspaceId: string): void {
	indexedWorkspaces.add(workspaceId);
}

export function peersIndexed(workspaceId: string): boolean {
	return indexedWorkspaces.has(workspaceId);
}

export function indexedPeersOf(workspaceId: string, spawnerSessionId: string): IndexedPeer[] {
	return [...(peerIndex.get(workspaceId)?.values() ?? [])].filter(
		(peer) => peer.spawnerSessionId === spawnerSessionId,
	);
}

export function recordPeerReport(peerSessionId: string, outcome: PeerOutcome, text: string): void {
	lastReports.set(peerSessionId, { outcome, text: text.slice(0, 2000), at: Date.now() });
}

export function lastPeerReport(
	peerSessionId: string,
): { outcome: PeerOutcome; text: string; at: number } | undefined {
	return lastReports.get(peerSessionId);
}
