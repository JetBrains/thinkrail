import {
	PROTOCOL_VERSION,
	type SessionState,
	type SessionStateRecord,
	type SessionSummary,
	type WsMethodName,
} from "@thinkrail/contracts";
import type { WireEvents } from "./wire";

const project = { id: "p", name: "repo", path: "/r", slug: "repo", lastOpened: 1 };
const workspace = { id: "w", projectId: "p", name: "main", branch: "main", worktreePath: "/r" };
const summary = (sessionId: string, updatedAt: number): SessionSummary => ({
	sessionId,
	workspaceId: "w",
	title: `Chat ${sessionId}`,
	model: null,
	thinkingLevel: "off",
	isStreaming: false,
	messageCount: 0,
	updatedAt,
	live: true,
});
export const askCall = {
	role: "assistant",
	timestamp: 1,
	content: [
		{
			type: "toolCall",
			id: "q",
			name: "ask_user_question",
			arguments: {
				questions: [{ question: "Which colour?", header: "", options: [{ label: "Red" }] }],
			},
		},
	],
};
export const asking = {
	execution: "running",
	needsInput: { interactionId: "i", kind: "tool-response", toolCallId: "q" },
} as const;
const chats = [summary("a", 2), summary("b", 1)];

const idle: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};
export const record = (sessionId: string, state: Partial<SessionState>): SessionStateRecord => ({
	sessionId,
	workspaceId: "w",
	projectId: "p",
	state: { ...idle, ...state },
});
export const failed = {
	completion: { completionId: "c", outcome: "failed", failure: "error" },
} as const;

const SENDS: readonly WsMethodName[] = ["session.prompt", "session.steer", "session.respondToTool"];

interface Request {
	id: string;
	method: WsMethodName;
	params: { sessionId?: string; text?: string; response?: unknown };
}

/** A host that answers reads at once, unless told to hold them, and leaves every send to the test. */
export function scriptedHost() {
	let events: WireEvents | undefined;
	let holding: WsMethodName | null = null;
	const held: Request[] = [];
	const sends: Request[] = [];
	const transcripts: Record<string, unknown[]> = {};
	const results: Partial<Record<WsMethodName, unknown>> = {
		"session.stateList": [],
		"workspace.list": [workspace],
		"session.list": chats,
		"session.create": { sessionId: "c" },
	};
	const answer = (request: Request) =>
		reply(request, {
			ok: true,
			result:
				request.method === "session.getMessages"
					? {
							summary: chats.find((c) => c.sessionId === request.params.sessionId),
							messages: transcripts[request.params.sessionId ?? ""] ?? [],
						}
					: results[request.method],
		});
	const reply = (request: Request, body: object) =>
		events?.message(JSON.stringify({ id: request.id, ...body }));
	return {
		sends,
		held,
		results,
		transcripts,
		reply,
		connect(_path: string, next: WireEvents) {
			events = next;
			queueMicrotask(() =>
				next.message(
					JSON.stringify({
						channel: "server.welcome",
						data: { protocolVersion: PROTOCOL_VERSION, projects: [project] },
					}),
				),
			);
			return {
				send(text: string) {
					const frame = JSON.parse(text) as Request;
					if (!frame.method) return;
					if (SENDS.includes(frame.method)) sends.push(frame);
					else if (frame.method === holding) held.push(frame);
					else queueMicrotask(() => answer(frame));
				},
				close() {},
			};
		},
		push: (channel: string, data: unknown) => events?.message(JSON.stringify({ channel, data })),
		drop: () => events?.close("network"),
		hold: (method: WsMethodName) => {
			holding = method;
		},
		release: () => {
			holding = null;
			for (const request of held.splice(0)) answer(request);
		},
		releaseFirst: () => {
			for (const request of held.splice(0, 1)) answer(request);
		},
		failHeld: (error: string) => {
			holding = null;
			for (const request of held.splice(0)) reply(request, { ok: false, error });
		},
	};
}
