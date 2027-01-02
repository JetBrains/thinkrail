import { beforeEach, describe, expect, test } from "bun:test";
import {
	SETTLED_REMOVAL_PROTOCOL_VERSION,
	type SessionStateRecord,
	WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION,
	type Workspace,
} from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { useAppStore } from "./appStore";
import {
	selectAutoSettledCounts,
	selectProjectIsRunning,
	selectProjectNeedsAttention,
	selectSettledRemovalCandidates,
	selectWorkspacePartition,
	selectWorkspaceSettleBlocked,
	selectWorkspaceSettledReason,
	settledReasonTitle,
	settledSince,
} from "./selectors";

const DAY = 24 * 60 * 60_000;
const NOW = 1_800_000_000_000;

function ws(id: string, overrides: Partial<Workspace> = {}): Workspace {
	return {
		id,
		projectId: "p1",
		name: id,
		branch: id,
		worktreePath: `/tmp/${id}`,
		baseBranch: "main",
		lastActiveAt: NOW - 1 * DAY,
		...overrides,
	};
}

function unstamped(id: string, overrides: Partial<Workspace> = {}): Workspace {
	const { lastActiveAt: _lastActiveAt, ...row } = ws(id, overrides);
	return row;
}

function session(
	workspaceId: string,
	state: Partial<SessionStateRecord["state"]>,
): Record<string, Record<string, SessionStateRecord>> {
	return {
		[workspaceId]: {
			s1: {
				sessionId: "s1",
				workspaceId,
				projectId: "p1",
				state: {
					execution: "idle",
					runId: null,
					needsInput: null,
					completion: null,
					completionUnread: false,
					queuedCount: 0,
					backgroundWork: false,
					...state,
				},
			},
		},
	};
}

beforeEach(() => {
	useAppStore.setState({
		protocolVersion: WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION,
		workspaceSettlingSupported: true,
		workspaceSettleAttentionSupported: true,
	});
});

const base = {
	workspaceSettlingSupported: true,
	workspaceSettleAttentionSupported: true,
	sessionStateByWorkspace: {},
	activeWorkspaceId: null,
	activeWorkspaceLiveLatch: false,
	settleIdleDays: 3 as number | null,
};

describe("selectWorkspaceSettledReason", () => {
	test("fresh rows are live, idle rows settle after the window, never with the window off", () => {
		expect(selectWorkspaceSettledReason(base, ws("fresh"), NOW)).toBeNull();
		const idle = ws("idle", { lastActiveAt: NOW - 4 * DAY });
		expect(selectWorkspaceSettledReason(base, idle, NOW)).toEqual({
			kind: "idle",
			since: NOW - 4 * DAY,
		});
		expect(selectWorkspaceSettledReason({ ...base, settleIdleDays: null }, idle, NOW)).toBeNull();
		expect(selectWorkspaceSettledReason({ ...base, settleIdleDays: 7 }, idle, NOW)).toBeNull();
	});

	test("a chat without a project never settles — not idle, not by an override", () => {
		const chat = ws("chat", { kind: "chat", lastActiveAt: NOW - 30 * DAY });
		expect(selectWorkspaceSettledReason(base, chat, NOW)).toBeNull();
		expect(
			selectWorkspaceSettledReason(base, { ...chat, settledOverride: "settled" }, NOW),
		).toBeNull();
	});

	test("an unstamped legacy row stays live until the host backfills it", () => {
		expect(selectWorkspaceSettledReason(base, unstamped("legacy"), NOW)).toBeNull();
	});

	test("actively working and Default rows never settle, whatever else says", () => {
		const parked = { lastActiveAt: NOW - 30 * DAY, settledOverride: "settled" as const };
		const needsInput = {
			interactionId: "tool:q1",
			kind: "tool-response" as const,
			toolCallId: "q1",
		};
		expect(
			selectWorkspaceSettledReason(
				{ ...base, sessionStateByWorkspace: session("busy", { execution: "running" }) },
				ws("busy", parked),
				NOW,
			),
		).toBeNull();
		expect(
			selectWorkspaceSettledReason(
				{
					...base,
					sessionStateByWorkspace: session("bg", {
						execution: "running",
						needsInput,
						backgroundWork: true,
					}),
				},
				ws("bg", parked),
				NOW,
			),
		).toBeNull();
		expect(
			selectWorkspaceSettledReason(base, ws("home", { ...parked, kind: "default" }), NOW),
		).toBeNull();
	});

	test("compaction and input admission block Settle without a running badge", () => {
		const state = {
			...base,
			sessionStateByWorkspace: session("busy", { settleBusy: true, completionUnread: true }),
		};
		expect(selectWorkspaceSettleBlocked(state, "busy")).toBe(true);
		expect(selectProjectIsRunning(state, "p1")).toBe(false);
		expect(selectProjectNeedsAttention(state, "p1")).toBe(true);
	});

	test.each(["running", "idle"] as const)(
		"a dialog while %s blocks Settle and keeps an overridden workspace visible",
		(execution) => {
			const workspace = ws("busy", { settledOverride: "settled" });
			const state = {
				...base,
				workspaces: { p1: [workspace] },
				sessionStateByWorkspace: session(workspace.id, {
					execution,
					needsInput: {
						interactionId: "dialog:clone",
						kind: "dialog",
						request: {
							id: "clone",
							sessionId: "s1",
							kind: "confirm",
							title: "Clone project?",
							message: "Approve clone",
						},
					},
				}),
			};
			expect(selectWorkspaceSettleBlocked(state, workspace.id)).toBe(true);
			expect(selectWorkspaceSettledReason(state, workspace, NOW)).toBeNull();
			expect(selectProjectIsRunning(state, "p1")).toBe(execution === "running");
			expect(selectProjectNeedsAttention(state, "p1")).toBe(true);
		},
	);

	test("manual settle overrides unread completions and unanswered questions, while auto-settle stays blocked", () => {
		const idle = { lastActiveAt: NOW - 30 * DAY };
		const parked = {
			...idle,
			settledOverride: "settled" as const,
			settledQuestions: { s1: { runId: null, interactionId: "tool:q1" } },
		};
		const needsInput = {
			interactionId: "tool:q1",
			kind: "tool-response" as const,
			toolCallId: "q1",
		};

		const unreadState = {
			...base,
			sessionStateByWorkspace: session("unread", { completionUnread: true }),
		};
		expect(selectWorkspaceSettleBlocked(unreadState, "unread")).toBe(false);
		expect(selectWorkspaceSettledReason(unreadState, ws("unread", idle), NOW)).toBeNull();
		// A persisted settled override alongside completionUnread (e.g. from pre-v148 markUnread) stays live.
		expect(selectWorkspaceSettledReason(unreadState, ws("unread", parked), NOW)).toBeNull();
		expect(
			selectProjectNeedsAttention(
				{
					workspaceSettlingSupported: true,
					workspaceSettleAttentionSupported: true,
					workspaces: { p1: [ws("unread", parked)] },
					sessionStateByWorkspace: session("unread", { completionUnread: true }),
				},
				"p1",
			),
		).toBe(true);

		const concurrent = {
			...base,
			sessionStateByWorkspace: session("live-q", { execution: "running", needsInput }),
		};
		expect(selectWorkspaceSettleBlocked(concurrent, "live-q")).toBe(true);
		expect(selectWorkspaceSettledReason(concurrent, ws("live-q", parked), NOW)).toBeNull();
		const liveQuestionState = {
			...base,
			sessionStateByWorkspace: session("live-q", {
				execution: "running",
				needsInput: { ...needsInput, blocksTurn: true },
			}),
		};
		expect(selectWorkspaceSettleBlocked(liveQuestionState, "live-q")).toBe(false);
		expect(selectWorkspaceSettledReason(liveQuestionState, ws("live-q", idle), NOW)).toBeNull();
		expect(selectWorkspaceSettledReason(liveQuestionState, ws("live-q", parked), NOW)).toEqual({
			kind: "override",
		});

		const restartedQuestionState = {
			...base,
			sessionStateByWorkspace: session("disk-q", { execution: "idle", needsInput }),
		};
		expect(selectWorkspaceSettleBlocked(restartedQuestionState, "disk-q")).toBe(false);
		expect(
			selectWorkspaceSettledReason(restartedQuestionState, ws("disk-q", idle), NOW),
		).toBeNull();
		expect(selectWorkspaceSettledReason(restartedQuestionState, ws("disk-q", parked), NOW)).toEqual(
			{ kind: "override" },
		);

		const runningState = {
			...base,
			sessionStateByWorkspace: session("busy", { execution: "running" }),
		};
		expect(selectWorkspaceSettleBlocked(runningState, "busy")).toBe(true);
		const bgWithQuestionState = {
			...base,
			sessionStateByWorkspace: session("bg-q", {
				execution: "running",
				needsInput: { ...needsInput, blocksTurn: true },
				backgroundWork: true,
			}),
		};
		expect(selectWorkspaceSettleBlocked(bgWithQuestionState, "bg-q")).toBe(true);

		// Pre-v148 hosts retain legacy attention precedence and Settle gating.
		const pre148Unread = { ...unreadState, workspaceSettleAttentionSupported: false };
		expect(selectWorkspaceSettleBlocked(pre148Unread, "unread")).toBe(true);
		expect(selectWorkspaceSettledReason(pre148Unread, ws("unread", parked), NOW)).toBeNull();
		const pre148Question = { ...liveQuestionState, workspaceSettleAttentionSupported: false };
		expect(selectWorkspaceSettleBlocked(pre148Question, "live-q")).toBe(true);
		expect(selectWorkspaceSettledReason(pre148Question, ws("live-q", parked), NOW)).toBeNull();
	});

	test("project attention and running rollups stay quiet for manually settled workspaces with open questions", () => {
		const needsInput = {
			interactionId: "tool:q1",
			kind: "tool-response" as const,
			toolCallId: "q1",
			blocksTurn: true as const,
		};
		const settledQuestion = ws("settled-q", {
			settledOverride: "settled",
			settledQuestions: { s1: { runId: null, interactionId: needsInput.interactionId } },
		});
		const liveQuestion = ws("live-q");
		const quietState = {
			workspaceSettlingSupported: true,
			workspaceSettleAttentionSupported: true,
			workspaces: { p1: [settledQuestion] },
			sessionStateByWorkspace: session("settled-q", { execution: "running", needsInput }),
		};
		expect(selectProjectNeedsAttention(quietState, "p1")).toBe(false);
		expect(selectProjectIsRunning(quietState, "p1")).toBe(false);

		for (const settledQuestions of [
			{},
			{ s2: { runId: null, interactionId: "tool:q1" } },
			{ s1: { runId: "prior", interactionId: "tool:q1" } },
			{ s1: { runId: null, interactionId: "tool:other" } },
		]) {
			const row = ws("settled-q", { settledOverride: "settled", settledQuestions });
			const visible = { ...base, ...quietState, workspaces: { p1: [row] } };
			expect(selectWorkspaceSettledReason(visible, row, NOW)).toBeNull();
			expect(selectProjectNeedsAttention(visible, "p1")).toBe(true);
			expect(selectProjectIsRunning(visible, "p1")).toBe(true);
		}
		const discovered = ws("settled-q", { settledOverride: "settled" });
		const disk = {
			...base,
			workspaces: { p1: [discovered] },
			sessionStateByWorkspace: session("settled-q", { execution: "idle", needsInput }),
		};
		expect(selectWorkspaceSettledReason(disk, discovered, NOW)).toBeNull();
		expect(selectProjectNeedsAttention(disk, "p1")).toBe(true);
		expect(selectProjectIsRunning(disk, "p1")).toBe(false);

		const pre148State = { ...quietState, workspaceSettleAttentionSupported: false };
		expect(selectProjectNeedsAttention(pre148State, "p1")).toBe(true);
		expect(selectProjectIsRunning(pre148State, "p1")).toBe(true);

		const legacyState = { ...quietState, workspaceSettlingSupported: false };
		expect(selectProjectNeedsAttention(legacyState, "p1")).toBe(true);
		expect(selectProjectIsRunning(legacyState, "p1")).toBe(true);

		const mixedState = {
			workspaceSettlingSupported: true,
			workspaceSettleAttentionSupported: true,
			workspaces: { p1: [settledQuestion, liveQuestion] },
			sessionStateByWorkspace: {
				...session("settled-q", { execution: "running", needsInput }),
				...session("live-q", { execution: "idle", needsInput }),
			},
		};
		expect(selectProjectNeedsAttention(mixedState, "p1")).toBe(true);
		expect(selectProjectIsRunning(mixedState, "p1")).toBe(false);
	});

	test("the user's override beats every automatic rule in both directions", () => {
		expect(
			selectWorkspaceSettledReason(base, ws("parked", { settledOverride: "settled" }), NOW),
		).toEqual({ kind: "override" });
		expect(
			selectWorkspaceSettledReason(
				base,
				ws("parked-at", { settledOverride: "settled", settledAt: NOW - 2 * DAY }),
				NOW,
			),
		).toEqual({ kind: "override", since: NOW - 2 * DAY });
		expect(
			settledReasonTitle(currentTranslator(), { kind: "override", since: NOW - 2 * DAY }, NOW),
		).toBe("Settled by you 2d ago");
		expect(
			selectWorkspaceSettledReason(
				base,
				ws("pinned", {
					settledOverride: "active",
					lastActiveAt: NOW - 90 * DAY,
					review: { kind: "pull-request", number: 1, state: "merged", changedAt: NOW - 80 * DAY },
				}),
				NOW,
			),
		).toBeNull();
	});

	test("a merged or closed review settles unless work happened after it; an open one keeps live", () => {
		const merged = ws("merged", {
			review: { kind: "pull-request", number: 7, state: "merged", changedAt: NOW - 2 * DAY },
			lastActiveAt: NOW - 3 * DAY,
		});
		expect(selectWorkspaceSettledReason(base, merged, NOW)).toEqual({
			kind: "review",
			state: "merged",
		});
		expect(
			selectWorkspaceSettledReason(base, { ...merged, lastActiveAt: NOW - 1 * DAY }, NOW),
		).toBeNull();
		expect(
			selectWorkspaceSettledReason(
				base,
				ws("incomplete-merged", {
					review: { kind: "pull-request", number: 6, state: "merged" },
					lastActiveAt: NOW - 1 * DAY,
				}),
				NOW,
			),
		).toBeNull();
		expect(
			selectWorkspaceSettledReason(
				base,
				ws("stale-open", {
					review: { kind: "pull-request", number: 8, state: "open" },
					lastActiveAt: NOW - 40 * DAY,
				}),
				NOW,
			),
		).toBeNull();
		expect(
			selectWorkspaceSettledReason(
				base,
				ws("legacy-host", {
					review: { kind: "pull-request", number: 9 },
					lastActiveAt: NOW - 40 * DAY,
				}),
				NOW,
			),
		).toBeNull();
	});

	test("the latched active workspace stays live; an unlatched one follows the rules", () => {
		const idle = ws("idle", { lastActiveAt: NOW - 10 * DAY });
		const latched = { ...base, activeWorkspaceId: "idle", activeWorkspaceLiveLatch: true };
		expect(selectWorkspaceSettledReason(latched, idle, NOW)).toBeNull();
		expect(
			selectWorkspaceSettledReason({ ...latched, activeWorkspaceLiveLatch: false }, idle, NOW),
		).toEqual({ kind: "idle", since: NOW - 10 * DAY });
		expect(
			selectWorkspaceSettledReason(latched, { ...idle, settledOverride: "settled" }, NOW),
		).toEqual({ kind: "override" });
	});
});

describe("selectWorkspacePartition", () => {
	const home = ws("home", { kind: "default", name: "Default", lastActiveAt: NOW });
	const rows = [
		home,
		ws("b-old", { name: "Bravo", lastActiveAt: NOW - 2 * DAY }),
		ws("a-new", { name: "Alpha", lastActiveAt: NOW - 1 * DAY }),
		ws("merged", {
			name: "Merged",
			review: { kind: "pull-request", number: 1, state: "merged", changedAt: NOW - 5 * DAY },
			lastActiveAt: NOW - 6 * DAY,
		}),
		ws("idle", { name: "Idle", lastActiveAt: NOW - 20 * DAY }),
	];
	const state = { ...base, workspaces: { p1: rows } };

	test("created order by default: Default first, then newest created first in both lists", () => {
		const partition = selectWorkspacePartition(state, "p1", NOW);
		expect(partition.live.map((w) => w.id)).toEqual(["home", "a-new", "b-old"]);
		expect(partition.settled.map((row) => row.workspace.id)).toEqual(["idle", "merged"]);
		expect(partition.settled.map((row) => row.reason.kind)).toEqual(["idle", "review"]);
	});

	test("recent order: Default stays first, then newest activity; settled rows sort the same way", () => {
		const reversed = { ...state, workspaces: { p1: [home, ...rows.slice(1).reverse()] } };
		const partition = selectWorkspacePartition(reversed, "p1", NOW, "recent");
		expect(partition.live.map((w) => w.id)).toEqual(["home", "a-new", "b-old"]);
		expect(partition.settled.map((row) => row.workspace.id)).toEqual(["merged", "idle"]);
	});

	test("recent order breaks activity ties newest created first", () => {
		const tied = [ws("first", { lastActiveAt: NOW }), ws("second", { lastActiveAt: NOW })];
		expect(
			selectWorkspacePartition({ ...base, workspaces: { p1: tied } }, "p1", NOW, "recent").live.map(
				(w) => w.id,
			),
		).toEqual(["second", "first"]);
	});

	test("an unknown project partitions to nothing", () => {
		expect(selectWorkspacePartition(state, "nope", NOW)).toEqual({
			live: [],
			settled: [],
		});
	});

	test("a pre-v78 host keeps the raw legacy order and ignores stale settled facts", () => {
		const legacyRows = [
			ws("home", { kind: "default", name: "Default" }),
			unstamped("first", { settledOverride: "settled" }),
			unstamped("second"),
		];
		expect(
			selectWorkspacePartition(
				{
					...base,
					workspaceSettlingSupported: false,
					workspaces: { p1: legacyRows },
				},
				"p1",
				NOW,
			),
		).toEqual({ live: legacyRows, settled: [] });
		const staleSettled = legacyRows[1];
		if (!staleSettled) throw new Error("expected the stale settled fixture");
		expect(
			selectWorkspaceSettledReason(
				{ ...base, workspaceSettlingSupported: false },
				staleSettled,
				NOW,
			),
		).toBeNull();
	});
});

test("only rows the shelf took on its own count toward the first-move notice", () => {
	const workspaces = {
		p1: [
			ws("home", { kind: "default", lastActiveAt: NOW - 90 * DAY }),
			ws("idle", { lastActiveAt: NOW - 20 * DAY }),
			ws("merged", {
				review: { kind: "pull-request", number: 1, state: "merged", changedAt: NOW - DAY },
				lastActiveAt: NOW - 2 * DAY,
			}),
			ws("parked", { settledOverride: "settled" }),
			ws("fresh"),
		],
		p2: [ws("p2-parked", { projectId: "p2", settledOverride: "settled" })],
		p3: [ws("p3-idle", { projectId: "p3", lastActiveAt: NOW - 10 * DAY })],
	};
	expect(selectAutoSettledCounts({ ...base, workspaces }, NOW)).toEqual([
		{ projectId: "p1", count: 2 },
		{ projectId: "p3", count: 1 },
	]);
	expect(
		selectAutoSettledCounts({ ...base, workspaceSettlingSupported: false, workspaces }, NOW),
	).toEqual([]);
});

test("partial state excludes only incomplete workspaces from removal until a complete scan", () => {
	const initial = useAppStore.getState();
	const candidates = () =>
		selectSettledRemovalCandidates(useAppStore.getState(), NOW).map((row) => row.workspace.id);
	try {
		useAppStore.setState({
			...base,
			workspaces: {
				p1: ["healthy", "unknown"].map((id) => ws(id, { lastActiveAt: NOW - 60 * DAY })),
			},
			settledRemovalDays: 30,
			protocolVersion: SETTLED_REMOVAL_PROTOCOL_VERSION,
		});
		initial.installSessionStateSnapshot([], ["unknown"]);
		expect(candidates()).toEqual(["healthy"]);
		initial.installSessionStateSnapshot([]);
		expect(candidates().sort()).toEqual(["healthy", "unknown"]);
		initial.setStatus("disconnected");
		expect(candidates()).toEqual([]);
	} finally {
		useAppStore.setState(initial, true);
	}
});

test("removal candidates are rows settled for at least settledRemovalDays, by when they reached the shelf", () => {
	const workspaces = {
		p1: [
			ws("home", { kind: "default", lastActiveAt: NOW - 90 * DAY }),
			ws("idle-long", { lastActiveAt: NOW - 40 * DAY }),
			ws("idle-short", { lastActiveAt: NOW - 20 * DAY }),
			ws("merged-long", {
				review: { kind: "pull-request", number: 1, state: "merged", changedAt: NOW - 30 * DAY },
				lastActiveAt: NOW - 31 * DAY,
			}),
			ws("parked-long", { settledOverride: "settled", settledAt: NOW - 30 * DAY }),
			ws("parked-question", { settledOverride: "settled", settledAt: NOW - 45 * DAY }),
			ws("parked-unknown", { settledOverride: "settled" }),
			ws("pinned", { settledOverride: "active", lastActiveAt: NOW - 90 * DAY }),
		],
		p2: [ws("p2-idle", { projectId: "p2", lastActiveAt: NOW - 60 * DAY })],
	};
	const needsInput = {
		interactionId: "tool:q1",
		kind: "tool-response" as const,
		toolCallId: "q1",
		blocksTurn: true as const,
	};
	const ids = (settledRemovalDays: number | null, installed = true) =>
		selectSettledRemovalCandidates(
			{
				...base,
				sessionStateByWorkspace: session("parked-question", {
					execution: "running",
					needsInput,
				}),
				workspaces,
				settledRemovalDays,
				protocolVersion: SETTLED_REMOVAL_PROTOCOL_VERSION,
				sessionStateSnapshot: installed ? { incompleteWorkspaceIds: new Set() } : null,
			},
			NOW,
		).map((row) => row.workspace.id);
	expect(ids(null)).toEqual([]);
	expect(ids(30, false)).toEqual([]);
	expect(ids(30).sort()).toEqual(["idle-long", "merged-long", "p2-idle", "parked-long"]);
	expect(ids(60)).toEqual([]);
	expect(
		selectSettledRemovalCandidates(
			{
				...base,
				workspaces,
				settledRemovalDays: 30,
				protocolVersion: SETTLED_REMOVAL_PROTOCOL_VERSION - 1,
				sessionStateSnapshot: { incompleteWorkspaceIds: new Set() },
			},
			NOW,
		),
	).toEqual([]);
	expect(
		settledSince(
			{
				workspace: ws("x", { lastActiveAt: NOW - 10 * DAY }),
				reason: { kind: "idle", since: NOW - 10 * DAY },
			},
			3,
		),
	).toBe(NOW - 7 * DAY);
});

test("settled capability survives reconnect limbo until the next welcome decides", () => {
	const store = useAppStore.getState();
	store.setStatus("disconnected");
	expect(useAppStore.getState().protocolVersion).toBeNull();
	expect(useAppStore.getState().workspaceSettlingSupported).toBe(true);
	expect(useAppStore.getState().workspaceSettleAttentionSupported).toBe(true);
	store.installWelcomeSnapshot(WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION - 1, [], []);
	expect(useAppStore.getState().workspaceSettlingSupported).toBe(true);
	expect(useAppStore.getState().workspaceSettleAttentionSupported).toBe(false);
	store.installWelcomeSnapshot(77, [], []);
	expect(useAppStore.getState().workspaceSettlingSupported).toBe(false);
	expect(useAppStore.getState().workspaceSettleAttentionSupported).toBe(false);
});

describe("the active-workspace live latch", () => {
	test("selecting a live workspace latches it; selecting a settled one does not", () => {
		const store = useAppStore.getState();
		store.setWorkspaces("p1", [ws("fresh"), ws("idle", { lastActiveAt: NOW - 400 * DAY })]);
		store.activateWorkspace({ id: "fresh", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(true);
		store.activateWorkspace({ id: "idle", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(false);
	});

	test("re-activating the current workspace keeps its latch instead of re-judging it", () => {
		const store = useAppStore.getState();
		const aging = ws("aging", { lastActiveAt: Date.now() - 1000 });
		store.setWorkspaces("p1", [aging]);
		store.activateWorkspace({ id: "aging", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(true);
		store.updateWorkspace(ws("aging", { lastActiveAt: NOW - 400 * DAY }));
		store.activateWorkspace({ id: "aging", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(true);
		store.activateWorkspace({ id: "fresh", projectId: "p1" });
		store.setWorkspaces("p1", [ws("fresh"), ws("aging", { lastActiveAt: NOW - 400 * DAY })]);
		store.activateWorkspace({ id: "aging", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(false);
	});

	test("a history jump into a settled chat judges the destination like any other selection", () => {
		const store = useAppStore.getState();
		store.setWorkspaces("p1", [
			ws("fresh", { lastActiveAt: NOW - 1000 }),
			ws("dormant", { lastActiveAt: NOW - 400 * DAY }),
		]);
		store.activateWorkspace({ id: "fresh", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(true);
		store.requestChatLocation({
			workspaceId: "dormant",
			projectId: "p1",
			sessionId: "s1",
			messageIndex: 0,
			anchorText: "old plan",
		});
		const state = useAppStore.getState();
		expect(state.activeWorkspaceId).toBe("dormant");
		expect(state.activeWorkspaceLiveLatch).toBe(false);
		expect(
			selectWorkspacePartition(state, "p1", NOW).settled.map((row) => row.workspace.id),
		).toEqual(["dormant"]);
	});

	test("real work pushed for the active row re-arms the latch; other rows' pushes do not", () => {
		const store = useAppStore.getState();
		store.setWorkspaces("p1", [ws("fresh"), ws("idle", { lastActiveAt: NOW - 400 * DAY })]);
		store.activateWorkspace({ id: "idle", projectId: "p1" });
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(false);
		store.updateWorkspace(ws("fresh", { lastActiveAt: Date.now() }));
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(false);
		store.updateWorkspace(ws("idle", { lastActiveAt: Date.now() }));
		expect(useAppStore.getState().activeWorkspaceLiveLatch).toBe(true);
	});

	test("the shelf view state toggles and pages per project", () => {
		const store = useAppStore.getState();
		store.toggleSettledShelf("p1");
		expect(useAppStore.getState().settledShelfExpanded.p1).toBe(true);
		store.toggleSettledShelf("p1", true);
		expect(useAppStore.getState().settledShelfExpanded.p1).toBe(true);
		store.toggleSettledShelf("p1");
		expect(useAppStore.getState().settledShelfExpanded.p1).toBeUndefined();
		store.showMoreSettled("p1", 35);
		expect(useAppStore.getState().settledShelfShown.p1).toBe(35);
		store.showMoreSettled("p1", 5);
		expect(useAppStore.getState().settledShelfShown.p1).toBe(35);
	});
});
