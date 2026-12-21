import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type PiEvent,
	type ReviewComment,
	type ReviewSnapshot,
	SUBAGENT_COMPLETION_CUSTOM_TYPE,
	type SubagentCompletionDetails,
	TODO_REVIEW_FIX_CUSTOM_TYPE,
	WS_CHANNELS,
	type WsClientMessage,
	type WsParams,
} from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	keepComposerFull,
	openFixtureProject,
	openPersistedChat,
} from "./fixtures/app";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";

const REVIEWER = "0197f000-0000-7000-8000-00000000c001";
const LOOP = "loop-review-e2e";
const TITLE = "Review loop";

interface LoopWire {
	overrides: WsParams<"review.commentOverride">[];
	snapshot: ReviewSnapshot | undefined;
	sessionId: string;
	workspaceId: string;
}

function finding(
	id: string,
	round: number,
	status: ReviewComment["status"],
	body: string,
	overrides: Partial<ReviewComment> = {},
): ReviewComment {
	return {
		id,
		reviewId: "rev_loop",
		kind: "review",
		anchor: null,
		body,
		status,
		anchorState: "anchored",
		author: "agent",
		loop: { id: LOOP, round, childSessionId: REVIEWER },
		createdAt: 1_000 + round,
		sentAt: 1_000 + round,
		...overrides,
	};
}

function overridden(comment: ReviewComment, action: "fix" | "dismiss"): ReviewComment {
	const at = Date.now();
	if (action === "fix") {
		const { resolvedAt: _at, resolvedBy: _by, resolveNote: _note, ...open } = comment;
		return { ...open, status: "sent", triage: { action, by: "user", at } };
	}
	return {
		...comment,
		status: "dismissed",
		resolvedBy: "user",
		triage: { action, by: "user", at },
	};
}

async function routeLoopWire(page: Page, wire: LoopWire): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser: WebSocketRoute) => {
		const server = browser.connectToServer();
		const send = (frame: unknown) => browser.send(JSON.stringify(frame));
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame) || frame.method !== "review.commentOverride")
				return server.send(message);
			const params = frame.params as WsParams<"review.commentOverride">;
			const snapshot = wire.snapshot;
			if (!snapshot) return server.send(message);
			wire.overrides.push(params);
			const comments = snapshot.comments.map((comment) =>
				comment.id === params.commentId ? overridden(comment, params.action) : comment,
			);
			wire.snapshot = { ...snapshot, comments };
			const updated = comments.find((comment) => comment.id === params.commentId);
			send({ id: frame.id, ok: true, result: updated });
			send({
				channel: WS_CHANNELS.reviewChanged,
				data: { workspaceId: wire.workspaceId, review: snapshot.review, comments },
			});
			const event = {
				type: "message_end",
				message: {
					role: "custom",
					customType: TODO_REVIEW_FIX_CUSTOM_TYPE,
					content: `The user overrides the triage of reviewer finding ${params.commentId}.`,
					display: true,
					details: {
						itemId: "",
						itemTitle: "",
						override: params.action,
						comments: updated ? [{ id: updated.id, kind: updated.kind, body: updated.body }] : [],
					},
					timestamp: Date.now(),
				},
			} satisfies PiEvent;
			send({ channel: WS_CHANNELS.piEvent, data: { sessionId: wire.sessionId, event } });
		});
		server.onMessage((message) => browser.send(message));
	});
}

const usage = (cost: number) => ({
	input: 38_000,
	output: 2_400,
	cacheRead: 0,
	cacheWrite: 0,
	cost,
	turns: 7,
	contextTokens: 0,
});

function seedChat(root: string): string {
	const now = Date.now();
	const round = (n: number, cost: number, costs: number[]) => ({
		childSessionId: REVIEWER,
		roleName: "reviewer",
		task: "Review the retry helper change",
		status: "completed" as const,
		model: "openai/gpt-5",
		usage: usage(cost),
		durationMs: 84_000,
		reviewLoop: { id: LOOP, round: n, rounds: 3, costs },
	});
	const completion: SubagentCompletionDetails = {
		...round(2, 0.083, [0.214, 0.083]),
		delivery: "wake",
	};
	return seedWorkspaceSession(root, {
		name: TITLE,
		messages: [
			{
				role: "user",
				text: "Change the retry helper and have it reviewed.",
				timestamp: now - 600_000,
			},
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "agent-review-1",
						name: "Agent",
						arguments: { subagent_type: "reviewer", task: "Review the retry helper change" },
					},
				],
				stopReason: "toolUse",
				timestamp: now - 590_000,
			},
			{
				role: "toolResult",
				toolCallId: "agent-review-1",
				toolName: "Agent",
				content: [{ type: "text", text: "Four findings; see Review." }],
				details: round(1, 0.214, [0.214]),
				isError: false,
				timestamp: now - 500_000,
			},
			{
				role: "assistant",
				text: "Triaged the findings; asked the reviewer to check again.",
				timestamp: now - 400_000,
			},
			{
				role: "custom",
				customType: SUBAGENT_COMPLETION_CUSTOM_TYPE,
				text: `Subagent "reviewer" (${REVIEWER}) completed:\n\nOne finding remains.`,
				details: completion,
				timestamp: now - 300_000,
			},
		],
	}).id;
}

function seedReview(workspaceId: string, sessionId: string): ReviewSnapshot {
	const sent = { sessionId };
	const snapshot: ReviewSnapshot = {
		review: { id: "rev_loop", workspaceId, status: "open", baseSha: "HEAD", createdAt: 1 },
		comments: [
			finding("rc_loop0001", 1, "resolved", "Blocking: the retry delay never grows.", {
				...sent,
				resolvedBy: "agent",
				resolveNote: "Doubled the delay per attempt.",
				triage: { action: "fix", reason: "Doubled the delay per attempt.", by: "agent", at: 2_000 },
			}),
			finding("rc_loop0002", 1, "dismissed", "Non-blocking: rename attempt to tries.", {
				...sent,
				resolvedBy: "agent",
				resolveNote: "The codebase says attempt everywhere.",
				triage: {
					action: "dismiss",
					reason: "The codebase says attempt everywhere.",
					by: "agent",
					at: 2_000,
				},
			}),
			finding("rc_loop0003", 1, "sent", "Blocking: a 404 is retried like a 503.", {
				...sent,
				triage: {
					action: "escalate",
					reason: "Should a 404 fail at once?",
					by: "agent",
					at: 2_000,
				},
			}),
			finding(
				"rc_loop0004",
				1,
				"sent",
				"Non-blocking: the helper lacks a test for zero attempts.",
				sent,
			),
			finding("rc_loop0005", 2, "sent", "Blocking: the jitter can make the delay negative.", sent),
		],
	};
	mkdirSync(join(E2E_DATA_DIR, "reviews"), { recursive: true });
	writeFileSync(join(E2E_DATA_DIR, "reviews", `${workspaceId}.json`), JSON.stringify(snapshot));
	return snapshot;
}

test("the reviewer's strip tallies each round and the Review panel groups its findings with triage and overrides", async ({
	page,
}) => {
	const wire: LoopWire = { overrides: [], snapshot: undefined, sessionId: "", workspaceId: "" };
	await routeLoopWire(page, wire);
	await keepComposerFull(page);
	await openFixtureProject(page);
	const root = realpathSync(E2E_FIXTURE_REPO);
	const workspace = (
		JSON.parse(readFileSync(join(E2E_DATA_DIR, "workspaces.json"), "utf8")) as {
			id: string;
			kind?: string;
			worktreePath: string;
		}[]
	).find((w) => w.kind === "default" && w.worktreePath === root);
	if (!workspace) throw new Error("expected the fixture project's default workspace");
	wire.workspaceId = workspace.id;
	wire.sessionId = seedChat(root);
	wire.snapshot = seedReview(workspace.id, wire.sessionId);
	await enterDefaultWorkspace(page);
	await openPersistedChat(page, TITLE);
	await expect(page.getByTestId("chat-input")).toBeVisible();

	const result = page.getByTestId("subagent-completion").getByTestId("review-loop-strip");
	await expect(result).toHaveAttribute("data-round", "2");
	await expect(result.getByTestId("review-loop-round")).toHaveText("Round 2 of 3");
	await expect(result.getByTestId("review-loop-tally")).toHaveText("1 finding: 1 open");
	await expect(result.getByTestId("review-loop-costs")).toHaveText(
		"Cost per round: $0.214 · $0.083",
	);

	const card = page.locator('[data-testid="tool-card"][data-tool="Agent"]');
	await expect(card.getByTestId("tool-card-toggle")).toContainText("review round 1 of 3");
	await card.getByTestId("tool-card-toggle").click();
	const strip = card.getByTestId("review-loop-strip");
	await expect(strip.getByTestId("review-loop-tally")).toHaveText(
		"4 findings: 1 fixed · 1 dismissed · 1 escalated · 1 open",
	);
	await strip.scrollIntoViewIfNeeded();
	await shot(strip, "review-loop", "strip");
	await shot(page.getByTestId("chat-scroll"), "review-loop", "transcript");

	await strip.getByTestId("review-loop-open").click();
	const panel = page.getByTestId("review-panel");
	await expect(panel).toBeVisible();
	const sections = panel.getByTestId("review-loop-section");
	await expect(sections).toHaveCount(2);
	await expect(sections.first()).toContainText("Reviewer · round 1");
	await expect(sections.first().getByTestId("review-loop-section-tally")).toHaveText(
		"4 findings: 1 fixed · 1 dismissed · 1 escalated · 1 open",
	);
	const row = (id: string) =>
		panel.locator(`[data-testid="review-comment"][data-focus-row="${id}"]`);
	await expect(row("rc_loop0003").getByTestId("review-comment-triage")).toHaveText("Needs you");
	await expect(row("rc_loop0003").getByTestId("review-comment-reason")).toHaveText(
		"Question: Should a 404 fail at once?",
	);
	await expect(row("rc_loop0002").getByTestId("review-comment-reason")).toHaveText(
		"Dismissed: The codebase says attempt everywhere.",
	);
	await shot(panel, "review-loop", "review-panel");

	await row("rc_loop0003").getByTestId("review-comment-override-fix").click();
	await expect
		.poll(() => wire.overrides)
		.toEqual([{ workspaceId: workspace.id, commentId: "rc_loop0003", action: "fix" }]);
	await expect(row("rc_loop0003").getByTestId("review-comment-triage")).toHaveText("Open · by you");
	await expect(row("rc_loop0003").getByTestId("review-comment-override-fix")).toHaveCount(0);
	await row("rc_loop0002").hover();
	await row("rc_loop0002").getByTestId("review-comment-fix-anyway").click();
	await expect.poll(() => wire.overrides.length).toBe(2);
	expect(wire.overrides[1]).toMatchObject({ commentId: "rc_loop0002", action: "fix" });
	await expect(row("rc_loop0002").getByTestId("review-comment-triage")).toHaveText("Open · by you");
	await expect(result.getByTestId("review-loop-tally")).toHaveText("1 finding: 1 open");
	await expect(strip.getByTestId("review-loop-tally")).toHaveText("4 findings: 1 fixed · 3 open");
	const turns = page.locator('[data-testid="review-fix-card"][data-override="fix"]');
	await expect(turns).toHaveCount(2);
	await expect(turns.first()).toContainText("Fix this reviewer finding anyway");
});
