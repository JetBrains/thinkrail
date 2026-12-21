import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createFauxCore,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import {
	isTodoReviewFixMessage,
	type ReviewFixDetails,
	type TranscriptMessage,
	type Workspace,
} from "@thinkrail/contracts";
import {
	configurePiRuntime,
	createSession,
	disposeAllSessions,
	type FindingsReport,
	promptSession,
	setReviewCommentHandler,
	setSessionManagerFactory,
	setSessionPublisher,
	setSkillAdmissionResolver,
	setSubagentOutcomeHook,
	settleSessionsForShutdown,
	toWireModel,
} from "../agent";
import { admissionContextFor } from "../agent/skillAdmission";
import { saveWorkspaces } from "../persistence";
import {
	addComment,
	getReviewSnapshot,
	markCommentsSent,
	resolveCommentFromAgent,
	updateComment,
} from "../reviews";
import { resetConfigCache, updateConfig } from "../settings";
import { handleRequest } from "./handlers";
import {
	fileReviewLoopReport,
	installReviewLoopHook,
	overrideReviewFinding,
	REVIEW_LOOP_INSTRUCTION,
} from "./reviewLoop";

const model = {
	id: "review-loop",
	name: "review-loop",
	reasoning: false,
	input: ["text"] as ("text" | "image")[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
};
const faux = createFauxCore({
	provider: "review-loop",
	api: "review-loop",
	models: [model],
	tokensPerSecond: 10000,
});
const WS = "ws-review-loop";
const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
};
const root = mkdtempSync(join(tmpdir(), "server-review-loop-"));
const managers = new Map<string, SessionManager>();
let worktree: string;

beforeAll(async () => {
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider("review-loop", {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	setSessionManagerFactory((cwd) => {
		const manager = SessionManager.inMemory(cwd);
		managers.set(manager.getSessionId(), manager);
		return manager;
	});
	setSessionPublisher(() => {});
	setSkillAdmissionResolver(() => admissionContextFor({ piResourceTrust: "granted" }));
	setReviewCommentHandler((sessionId, commentId, note, outcome) => ({
		resolvedBody: resolveCommentFromAgent(sessionId, commentId, note, outcome).body,
	}));
});

afterAll(async () => {
	setReviewCommentHandler(null);
	setSubagentOutcomeHook(null);
	setSkillAdmissionResolver(() => admissionContextFor(undefined));
	await settleSessionsForShutdown();
	disposeAllSessions();
	configurePiRuntime(null);
	setSessionManagerFactory((cwd) => SessionManager.create(cwd));
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	process.env.THINKRAIL_DATA_DIR = mkdtempSync(join(root, "data-"));
	worktree = mkdtempSync(join(root, "wt-"));
	resetConfigCache();
	writeFileSync(join(worktree, "a.ts"), "const a = 1;\nconst b = 2;\n");
	saveWorkspaces([
		{
			id: WS,
			projectId: "p1",
			name: "w",
			branch: "main",
			baseBranch: "main",
			worktreePath: worktree,
			createdAt: 0,
		} as Workspace,
	]);
	faux.setResponses([]);
});

afterEach(() => {
	resetConfigCache();
});

const findingsJson = (findings: object[], verdict = "request_changes") =>
	[
		"The review.",
		"Verdict: Request changes",
		"```json",
		JSON.stringify({ verdict, findings }),
		"```",
	].join("\n");

const TWO_FINDINGS = findingsJson([
	{ id: "f1", path: "a.ts", startLine: 1, body: "Blocking: a is never read." },
	{ id: "f2", body: "Non-blocking: name the constant." },
]);

function report(overrides: Partial<FindingsReport> = {}): FindingsReport {
	return {
		spawnerSessionId: "chat-session",
		topLevel: true,
		childSessionId: "reviewer-session",
		roleName: "reviewer",
		status: "completed",
		finalText: TWO_FINDINGS,
		loop: { id: "loop-1", round: 1, rounds: 3, costs: [0.01] },
		...overrides,
	};
}

function messagesOf(sessionId: string): TranscriptMessage[] {
	const manager = managers.get(sessionId);
	if (!manager) throw new Error(`no manager for ${sessionId}`);
	return manager.buildSessionContext().messages as TranscriptMessage[];
}

function reviewFixes(sessionId: string): ReviewFixDetails[] {
	return messagesOf(sessionId).flatMap((message) =>
		isTodoReviewFixMessage(message) ? [message.details] : [],
	);
}

async function waitFor(read: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!(await read())) {
		if (Date.now() > until) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

async function chatSession(): Promise<string> {
	const { sessionId } = await createSession({
		cwd: worktree,
		workspaceId: WS,
		model: toWireModel(faux.getModel()),
		modelOptional: true,
	});
	return sessionId;
}

test("a top-level reviewer's findings are filed as loop comments sent to the chat, and the note says how to triage them", async () => {
	const note = await fileReviewLoopReport(WS, report());
	const { comments } = await getReviewSnapshot(WS);
	expect(comments).toHaveLength(2);
	const [anchored, overall] = comments;
	expect(anchored).toMatchObject({
		kind: "inline",
		author: "agent",
		status: "sent",
		sessionId: "chat-session",
		loop: { id: "loop-1", round: 1, childSessionId: "reviewer-session" },
		anchor: { path: "a.ts" },
	});
	expect(overall).toMatchObject({ kind: "review", status: "sent", anchor: null });
	expect(note).toContain("filed the reviewer's 2 findings in the user's Review panel");
	expect(note).toContain("review loop round 1 of 3");
	expect(note).toContain(`- ${anchored?.id} (a.ts:1): Blocking: a is never read.`);
	expect(note).toContain(`- ${overall?.id}: Non-blocking: name the constant.`);
	expect(note).toContain('outcome: "dismissed"');
	expect(note).toContain('outcome: "escalated"');
	expect(note).toContain("Triage each finding with resolve_comment");
	expect(note).toContain("ask_user_question");
	expect(note).toContain('resume: "reviewer-session"');
	expect(note).toContain("2 rounds left");
});

test("the last round tells the chat to stop reviewing", async () => {
	const note = await fileReviewLoopReport(
		WS,
		report({ loop: { id: "loop-1", round: 3, rounds: 3, costs: [0, 0, 0] } }),
	);
	expect(note).toContain(
		"last round: report what remains to the user; do not run the reviewer again",
	);
	expect(note).not.toContain("resume:");
});

test("a nested reviewer's findings stay drafts for the user", async () => {
	const note = await fileReviewLoopReport(
		WS,
		report({ topLevel: false, spawnerSessionId: "worker" }),
	);
	const { comments } = await getReviewSnapshot(WS);
	expect(comments.map((comment) => comment.status)).toEqual(["draft", "draft"]);
	expect(comments.every((comment) => comment.sessionId === undefined)).toBe(true);
	expect(note).toContain("as drafts");
	expect(note).toContain("You cannot resolve them");
});

test("malformed, missing or empty findings leave the report plain and file nothing", async () => {
	for (const finalText of [
		"Verdict: Approve. No json at all.",
		"```json\n{ not json }\n```",
		findingsJson([{ id: "f1" }]),
		findingsJson([], "approve"),
		undefined,
	])
		expect(await fileReviewLoopReport(WS, report({ finalText }))).toBeUndefined();
	expect((await getReviewSnapshot(WS)).comments).toHaveLength(0);
});

test("resolve_comment outcomes record the triage; dismiss and escalate need a reason and a loop finding", async () => {
	await fileReviewLoopReport(WS, report());
	const [fixed, other] = (await getReviewSnapshot(WS)).comments;
	if (!fixed || !other) throw new Error("expected two findings");
	resolveCommentFromAgent("chat-session", fixed.id, "Removed a.");
	expect(() => resolveCommentFromAgent("chat-session", other.id, undefined, "dismissed")).toThrow(
		"Say why in note",
	);
	resolveCommentFromAgent("chat-session", other.id, "Which name?", "escalated");
	let comments = (await getReviewSnapshot(WS)).comments;
	expect(comments[0]).toMatchObject({
		status: "resolved",
		resolvedBy: "agent",
		triage: { action: "fix", by: "agent" },
	});
	expect(comments[1]).toMatchObject({
		status: "sent",
		triage: { action: "escalate", reason: "Which name?", by: "agent" },
	});
	resolveCommentFromAgent("chat-session", other.id, "The name is fine.", "dismissed");
	comments = (await getReviewSnapshot(WS)).comments;
	expect(comments[1]).toMatchObject({
		status: "dismissed",
		resolveNote: "The name is fine.",
		triage: { action: "dismiss", reason: "The name is fine.", by: "agent" },
	});

	await fileReviewLoopReport(
		WS,
		report({ loop: { id: "loop-2", round: 1, rounds: 3, costs: [0] } }),
	);
	const third = (await getReviewSnapshot(WS)).comments[2];
	if (!third) throw new Error("expected the second loop's finding");
	expect(await updateComment({ workspaceId: WS, id: third.id, status: "resolved" })).toMatchObject({
		status: "resolved",
		resolvedBy: "user",
		triage: { action: "fix", by: "user" },
	});

	const human = await addComment({ workspaceId: WS, kind: "review", anchor: null, body: "Mine." });
	await markCommentsSent(WS, [human.id], "chat-session");
	expect(() => resolveCommentFromAgent("chat-session", human.id, "No.", "dismissed")).toThrow(
		"not a reviewer finding of a review loop",
	);
});

test("Override: Fix anyway reopens a dismissed finding and re-sends it to its chat; Dismiss closes an escalated one", async () => {
	const sessionId = await chatSession();
	faux.setResponses([fauxAssistantMessage("FIXING"), fauxAssistantMessage("NOTED")]);
	await fileReviewLoopReport(WS, report({ spawnerSessionId: sessionId }));
	const [first, second] = (await getReviewSnapshot(WS)).comments;
	if (!first || !second) throw new Error("expected two findings");
	resolveCommentFromAgent(sessionId, first.id, "Not a bug.", "dismissed");
	await expect(
		overrideReviewFinding({ workspaceId: WS, commentId: first.id, action: "dismiss" }),
	).rejects.toThrow("Only an escalated finding can be dismissed here.");

	const reopened = await overrideReviewFinding({
		workspaceId: WS,
		commentId: first.id,
		action: "fix",
		note: "It is a bug.",
	});
	expect(reopened).toMatchObject({
		status: "sent",
		sessionId,
		triage: { action: "fix", reason: "It is a bug.", by: "user" },
	});
	expect(reopened.resolveNote).toBeUndefined();
	await waitFor(() => reviewFixes(sessionId).length === 1);
	expect(reviewFixes(sessionId)[0]).toMatchObject({
		itemId: "",
		itemTitle: "",
		override: "fix",
		note: "It is a bug.",
		comments: [{ id: first.id, path: "a.ts" }],
	});

	resolveCommentFromAgent(sessionId, second.id, "Which name?", "escalated");
	const dismissed = await overrideReviewFinding({
		workspaceId: WS,
		commentId: second.id,
		action: "dismiss",
		note: "Keep it.",
	});
	expect(dismissed).toMatchObject({
		status: "dismissed",
		resolvedBy: "user",
		resolveNote: "Keep it.",
		triage: { action: "dismiss", by: "user" },
	});
	await waitFor(() => reviewFixes(sessionId).length === 2);
	expect(reviewFixes(sessionId)[1]).toMatchObject({ override: "dismiss" });

	await expect(
		handleRequest(
			"review.commentOverride",
			{ workspaceId: WS, commentId: second.id, action: "escalate" },
			{ clientKey: "test" },
		),
	).rejects.toThrow("Invalid review override");
	const human = await addComment({ workspaceId: WS, kind: "review", anchor: null, body: "Mine." });
	await expect(
		overrideReviewFinding({ workspaceId: WS, commentId: human.id, action: "fix" }),
	).rejects.toThrow("Only a reviewer's finding from a review loop can be overridden.");
});

test("a real chat's reviewer files its findings, the chat dismisses one with resolve_comment, and the Review fix rounds setting refuses the next round", async () => {
	updateConfig({ reviewAutoFixRounds: 1 });
	installReviewLoopHook();
	const sessionId = await chatSession();
	let reviewerPrompt = "";
	const reviewer: FauxResponseFactory[] = [
		(context) => {
			reviewerPrompt = JSON.stringify(context.messages.filter((m) => m.role === "system"));
			return fauxAssistantMessage(
				findingsJson([{ id: "f1", path: "a.ts", startLine: 2, body: "Blocking: b is unused." }]),
			);
		},
	];
	let reviewerId = "";
	const chat: FauxResponseFactory[] = [
		() =>
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "reviewer", task: "Review a.ts." }),
			),
		(context) => {
			const text = JSON.stringify(context.messages);
			const commentId = /- (rc_[0-9a-f]{8}) \(/.exec(text)?.[1] ?? "";
			return fauxAssistantMessage(
				fauxToolCall("resolve_comment", {
					commentId,
					outcome: "dismissed",
					note: "b is exported later.",
				}),
			);
		},
		async () => {
			reviewerId = (await getReviewSnapshot(WS)).comments[0]?.loop?.childSessionId ?? "";
			return fauxAssistantMessage(
				fauxToolCall("Agent", { resume: reviewerId, task: "Check again." }),
			);
		},
		() => fauxAssistantMessage("DONE"),
	];
	const route: FauxResponseFactory = (context, options, state, requestModel) => {
		const system = JSON.stringify(context.messages.filter((m) => m.role === "system"));
		const next = (system.includes("You are a reviewer") ? reviewer : chat).shift();
		if (!next) throw new Error("no scripted response left");
		return next(context, options, state, requestModel);
	};
	faux.setResponses(Array.from({ length: 8 }, () => route));
	await promptSession(sessionId, "Review my change.");
	await waitFor(() => chat.length === 0);
	await settleSessionsForShutdown();

	expect(reviewerPrompt).toContain("## Findings for the host");
	expect(REVIEW_LOOP_INSTRUCTION).toContain("## Findings for the host");
	const [finding] = (await getReviewSnapshot(WS)).comments;
	expect(finding).toMatchObject({
		author: "agent",
		status: "dismissed",
		sessionId,
		loop: { round: 1, childSessionId: reviewerId },
		triage: { action: "dismiss", reason: "b is exported later.", by: "agent" },
	});
	const results = messagesOf(sessionId).flatMap((message) =>
		message.role === "toolResult"
			? [message.content.map((block) => (block.type === "text" ? block.text : "")).join("")]
			: [],
	);
	expect(results[0]).toContain(`- ${finding?.id} (a.ts:2): Blocking: b is unused.`);
	expect(results[0]).toContain("This was the review loop's last round");
	expect(results[1]).toContain(`Dismissed review comment ${finding?.id}`);
	expect(results[2]).toBe(
		'Refused: "reviewer" has run 1 time in this review loop, the limit the user\'s Review fix rounds setting allows. Report the remaining findings to the user; do not retry.',
	);
});
