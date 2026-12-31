import { describe, expect, test } from "bun:test";
import {
	ACCEPTED_IMAGE_TYPES,
	base64EncodedLength,
	CHECK_COMMANDS,
	CODE_FONT_SIZE,
	clampToCodePoints,
	compareResourceHistory,
	confirmedEditPath,
	DEFAULT_CONFIG,
	FIRST_PROMPT_MAX_LENGTH,
	firstPromptHead,
	firstPromptOfTexts,
	hasControlCharacter,
	IMAGE_MAX_BASE64_BYTES,
	interruptedResource,
	isCodeFontSize,
	isDelegationRunDetails,
	isFontChoice,
	isFontFamilyRef,
	isFontWeightOffset,
	isJbcentralConnected,
	isJbcentralQuotaRefreshSeconds,
	isLiveResource,
	isLocalePreference,
	isPlanReviewResult,
	isQuestionPanelHeight,
	isRetriedAttempt,
	isSubagentAccess,
	isSubagentAdvisorModel,
	isSubagentCeilingValue,
	isSubagentDepth,
	isSubagentHostMaxConcurrent,
	isSubagentTierModel,
	isSubagentTreeCostUsd,
	isSubagentTreeTurns,
	isSubagentTreeTurnsMax,
	isTerminalFontSize,
	isValidTemplateName,
	isWindowsDeviceName,
	JBCENTRAL_QUOTA_REFRESH_SECONDS,
	LINE_WIDTH_COLUMNS,
	normalizeCheckCommands,
	normalizeFontSettings,
	parsePiPackageInput,
	QUESTION_PANEL_HEIGHT_PERCENT,
	REQUEST_IMAGE_BASE64_BUDGET,
	type ResourceRecord,
	resourceHistoryCursor,
	resourceOutcome,
	resourceParentId,
	resourceRecordId,
	resourceRuns,
	resourceTallyTotal,
	SUBAGENT_ACCESS_LEVELS,
	TERMINAL_FONT_SIZE,
	TODO_NUDGE_PREFIX,
	tallyResources,
} from "./domain";
import { WS_MAX_FRAME_BYTES } from "./wsProtocol";

describe("confirmedEditPath", () => {
	const patch = (name: string) => `--- ${name}\n+++ ${name}\n@@ -1,1 +1,1 @@\n-a\n+b\n`;

	test("preserves the spelling in pi's matching edit headers, including edge spaces", () => {
		for (const path of ["don’t.md", " @folder/会議\u3000メモ.md ", "file:///tmp/a%20b"]) {
			expect(confirmedEditPath({ patch: patch(path) })).toBe(path);
		}
	});

	test("rejects mismatched, incomplete, multiline and multiple file headers", () => {
		for (const value of [
			undefined,
			1,
			"--- a\n+++ a\n",
			patch("a").replace("+++ a", "+++ b"),
			patch("a\tb"),
			patch("a\nb"),
			patch("a") + patch("b"),
		]) {
			expect(confirmedEditPath({ patch: value })).toBeUndefined();
		}
	});
});

describe("isRetriedAttempt", () => {
	const failed = { role: "assistant", stopReason: "error" };
	const ok = { role: "assistant", stopReason: "stop" };
	const userMsg = { role: "user" };

	test("a failed assistant immediately followed by the retried assistant is superseded", () => {
		expect(isRetriedAttempt([userMsg, failed, ok], 1)).toBe(true);
	});

	test("a failed assistant followed by a user message is the run's terminal failure — visible", () => {
		expect(isRetriedAttempt([userMsg, failed, userMsg, ok], 1)).toBe(false);
	});

	test("a trailing failed assistant (nothing after it) stays visible", () => {
		expect(isRetriedAttempt([userMsg, failed], 1)).toBe(false);
	});

	test("a non-error assistant is never a retried attempt, even when another assistant follows", () => {
		expect(isRetriedAttempt([userMsg, ok, ok], 1)).toBe(false);
	});

	test("non-assistant roles and out-of-range indices are never retried attempts", () => {
		expect(isRetriedAttempt([userMsg, failed, ok], 0)).toBe(false);
		expect(isRetriedAttempt([userMsg, failed, ok], 7)).toBe(false);
	});

	test("an intervening toolResult breaks adjacency — pi's _prepareRetry re-runs the turn directly, so anything between the two means this was not a retry", () => {
		const toolResult = { role: "toolResult" };
		expect(isRetriedAttempt([userMsg, failed, toolResult, ok], 1)).toBe(false);
	});
});

describe("isPlanReviewResult", () => {
	const ok = {
		itemId: "t_1",
		itemTitle: "Wire login",
		verdict: "request_changes",
		summary: "one off-by-one",
		findings: [{ id: "c_1", kind: "inline", body: "off-by-one", path: "a.ts", startLine: 3 }],
	};

	test("accepts a well-formed verdict with findings", () => {
		expect(isPlanReviewResult(ok)).toBe(true);
		expect(isPlanReviewResult({ ...ok, verdict: "approve", findings: [] })).toBe(true);
	});

	test("rejects bad verdict, missing fields, and malformed findings", () => {
		expect(isPlanReviewResult({ ...ok, verdict: "maybe" })).toBe(false);
		expect(isPlanReviewResult({ ...ok, itemId: 1 })).toBe(false);
		expect(isPlanReviewResult({ ...ok, findings: "nope" })).toBe(false);
		expect(isPlanReviewResult({ ...ok, findings: [{ id: "c_1" }] })).toBe(false);
		expect(isPlanReviewResult(null)).toBe(false);
	});

	const finding = (extra: Record<string, unknown>) => ({
		...ok,
		findings: [{ id: "c_1", body: "b", ...extra }],
	});

	test("rejects a finding with an empty id/body or an unknown kind", () => {
		expect(isPlanReviewResult({ ...ok, findings: [{ id: "", body: "b" }] })).toBe(false);
		expect(isPlanReviewResult({ ...ok, findings: [{ id: "c_1", body: "" }] })).toBe(false);
		expect(isPlanReviewResult(finding({ kind: "nope" }))).toBe(false);
		expect(isPlanReviewResult(finding({ kind: "inline", path: "a.ts" }))).toBe(true);
	});

	test("rejects an incoherent or non-positive line range, and a line without a path", () => {
		expect(isPlanReviewResult(finding({ path: "a.ts", startLine: 0 }))).toBe(false);
		expect(isPlanReviewResult(finding({ path: "a.ts", startLine: 1.5 }))).toBe(false);
		expect(isPlanReviewResult(finding({ startLine: 3 }))).toBe(false); // line with no path
		expect(isPlanReviewResult(finding({ path: "a.ts", endLine: 3 }))).toBe(false); // endLine, no startLine
		expect(isPlanReviewResult(finding({ path: "a.ts", startLine: 5, endLine: 3 }))).toBe(false);
		expect(isPlanReviewResult(finding({ path: "a.ts", startLine: 3, endLine: 5 }))).toBe(true);
	});

	test("enforces cardinality: request_changes needs a finding, approve may have none", () => {
		expect(isPlanReviewResult({ ...ok, verdict: "request_changes", findings: [] })).toBe(false);
		expect(isPlanReviewResult({ ...ok, verdict: "approve", findings: [] })).toBe(true);
	});
});

describe("config defaults", () => {
	test("the shared custom layout-preset catalog starts empty", () => {
		expect(DEFAULT_CONFIG.customLayoutPresets).toEqual([]);
	});

	test("the composer grows to half the chat by default", () => {
		expect(DEFAULT_CONFIG).toHaveProperty("composerGrowthLimit", "half-chat");
	});

	test("JetBrains quota display defaults on with a bounded 30-second cadence", () => {
		expect(JBCENTRAL_QUOTA_REFRESH_SECONDS).toEqual({ min: 1, max: 3600, default: 30 });
		expect(DEFAULT_CONFIG).toHaveProperty("jbcentralQuotaEnabled", true);
		expect(DEFAULT_CONFIG).toHaveProperty("jbcentralQuotaRefreshSeconds", 30);
		for (const valid of [1, 30, 3600]) expect(isJbcentralQuotaRefreshSeconds(valid)).toBe(true);
		for (const invalid of [0, 3601, 1.5, "30", null]) {
			expect(isJbcentralQuotaRefreshSeconds(invalid)).toBe(false);
		}
	});

	test("chat lines default to an 80-symbol and file lines to a 120-symbol pane-bounded measure", () => {
		expect(LINE_WIDTH_COLUMNS).toEqual({ min: 40, max: 240, default: { chat: 80, file: 120 } });
		expect(DEFAULT_CONFIG).toMatchObject({
			chatLineWidth: LINE_WIDTH_COLUMNS.default.chat,
			fileLineWidth: LINE_WIDTH_COLUMNS.default.file,
			chatLineWidthBounded: true,
			fileLineWidthBounded: true,
		});
	});

	test("the question panel caps at 70% of the chat by default, in whole percents from 40 to 100", () => {
		expect(DEFAULT_CONFIG.questionPanelHeight).toBe(QUESTION_PANEL_HEIGHT_PERCENT.default);
		expect(QUESTION_PANEL_HEIGHT_PERCENT).toEqual({ min: 40, max: 100, default: 70 });
		for (const valid of [40, 60, 100]) expect(isQuestionPanelHeight(valid)).toBe(true);
		for (const invalid of [39, 101, 60.5, "60", null]) {
			expect(isQuestionPanelHeight(invalid)).toBe(false);
		}
	});

	test("voice input is on by default", () => {
		expect(DEFAULT_CONFIG.voiceInputEnabled).toBe(true);
	});

	test("the subagent ceiling defaults to edit, two levels, background commands and a 200-turn tree", () => {
		expect(DEFAULT_CONFIG).toMatchObject({
			subagentAccess: "edit",
			subagentMaxDepth: 2,
			subagentBackgroundCommands: true,
			subagentPeers: true,
			subagentTreeTurns: 200,
			subagentTreeTurnsMax: 600,
			subagentTreeCostUsd: null,
			subagentHostMaxConcurrent: 16,
		});
		expect(isSubagentAccess("read-only")).toBe(true);
		expect(isSubagentAccess("sandbox")).toBe(false);
		for (const valid of [1, 4]) expect(isSubagentDepth(valid)).toBe(true);
		for (const invalid of [0, 5, 1.5, "2"]) expect(isSubagentDepth(invalid)).toBe(false);
		for (const valid of [null, 1, 10_000]) expect(isSubagentTreeTurns(valid)).toBe(true);
		for (const invalid of [0, 10_001, 2.5]) expect(isSubagentTreeTurns(invalid)).toBe(false);
		expect(isSubagentTreeTurnsMax(null)).toBe(false);
		for (const valid of [null, 0.01, 25.5]) expect(isSubagentTreeCostUsd(valid)).toBe(true);
		for (const invalid of [0, -1, Number.NaN, 10_001]) {
			expect(isSubagentTreeCostUsd(invalid)).toBe(false);
		}
		for (const valid of [1, 64]) expect(isSubagentHostMaxConcurrent(valid)).toBe(true);
		for (const invalid of [0, 65]) expect(isSubagentHostMaxConcurrent(invalid)).toBe(false);
	});

	test("subagent presets: verify between read-only and edit, auto model tiers, check commands", () => {
		expect(SUBAGENT_ACCESS_LEVELS).toEqual(["read-only", "verify", "isolated", "edit"]);
		expect(isSubagentAccess("verify")).toBe(true);
		expect(DEFAULT_CONFIG).toMatchObject({
			subagentStrongestModel: "auto",
			subagentFastModel: "auto",
			subagentAdvisorModel: "strongest-other-provider",
		});
		const model = { provider: "openai", id: "gpt-6", name: "GPT 6", thinkingLevels: [] };
		for (const valid of ["auto", model]) expect(isSubagentTierModel(valid)).toBe(true);
		for (const invalid of ["strongest-other-provider", null, { provider: "x" }, "gpt-6"])
			expect(isSubagentTierModel(invalid)).toBe(false);
		for (const valid of ["strongest-other-provider", "strongest-same-provider", model])
			expect(isSubagentAdvisorModel(valid)).toBe(true);
		for (const invalid of ["auto", undefined, { ...model, id: "" }])
			expect(isSubagentAdvisorModel(invalid)).toBe(false);
		expect(normalizeCheckCommands([" bun run test ", "", "bun run test", "bun run lint"])).toEqual([
			"bun run test",
			"bun run lint",
		]);
		expect(normalizeCheckCommands([])).toEqual([]);
		for (const invalid of [
			"bun test",
			[1],
			["a\nb"],
			["x".repeat(CHECK_COMMANDS.maxLength + 1)],
			Array.from({ length: CHECK_COMMANDS.maxCount + 1 }, (_, index) => `check ${index}`),
		])
			expect(normalizeCheckCommands(invalid)).toBeNull();
	});

	test("workspace ceiling values validate per field; false turns a budget off and null never stores", () => {
		expect(isSubagentCeilingValue("access", "read-only")).toBe(true);
		expect(isSubagentCeilingValue("access", null)).toBe(false);
		expect(isSubagentCeilingValue("maxDepth", 4)).toBe(true);
		expect(isSubagentCeilingValue("backgroundCommands", "yes")).toBe(false);
		expect(isSubagentCeilingValue("peers", false)).toBe(true);
		expect(isSubagentCeilingValue("peers", "off")).toBe(false);
		expect(isSubagentCeilingValue("treeTurns", false)).toBe(true);
		expect(isSubagentCeilingValue("treeTurns", null)).toBe(false);
		expect(isSubagentCeilingValue("treeTurns", 300)).toBe(true);
		expect(isSubagentCeilingValue("treeCostUsd", 0)).toBe(false);
		expect(isSubagentCeilingValue("treeCostUsd", false)).toBe(true);
	});
});

describe("JetBrains Central health", () => {
	test("only configured, signed-in, non-stopped Central is connected", () => {
		expect(
			isJbcentralConnected({
				state: "configured",
				version: "1.6.2",
				signedOut: false,
				proxyStopped: false,
			}),
		).toBe(true);
		expect(
			isJbcentralConnected({
				state: "configured",
				version: "1.6.2",
				signedOut: true,
				proxyStopped: false,
			}),
		).toBe(false);
		expect(
			isJbcentralConnected({
				state: "configured",
				version: "1.6.2",
				signedOut: false,
				proxyStopped: true,
			}),
		).toBe(false);
		expect(isJbcentralConnected({ state: "supported", version: "1.6.2", signedOut: false })).toBe(
			false,
		);
	});
});

describe("image payload ceiling", () => {
	test("base64EncodedLength matches the real encoded length across quantum boundaries", () => {
		for (const n of [0, 1, 2, 3, 4, 5, 100, 3 * 1024]) {
			expect(base64EncodedLength(n)).toBe(Buffer.alloc(n).toString("base64").length);
		}
	});

	test("the shared ceiling is pi's 4.5MB encoded-base64 cap (headroom under Anthropic's 5MB API limit)", () => {
		expect(IMAGE_MAX_BASE64_BYTES).toBe(4.5 * 1024 * 1024);
	});

	test("a message's image budget leaves room for its text under the 16MB WebSocket frame cap", () => {
		expect(WS_MAX_FRAME_BYTES).toBe(16 * 1024 * 1024);
		expect(REQUEST_IMAGE_BASE64_BUDGET).toBe(12 * 1024 * 1024);
		expect(REQUEST_IMAGE_BASE64_BUDGET).toBeLessThan(WS_MAX_FRAME_BYTES);
		expect(REQUEST_IMAGE_BASE64_BUDGET).toBeGreaterThan(IMAGE_MAX_BASE64_BYTES * 2);
	});

	test("the provider-accepted media types are exactly png/jpeg/gif/webp", () => {
		expect([...ACCEPTED_IMAGE_TYPES].sort()).toEqual([
			"image/gif",
			"image/jpeg",
			"image/png",
			"image/webp",
		]);
	});
});

describe("isDelegationRunDetails", () => {
	const usage = {
		input: 1,
		output: 2,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.01,
		turns: 1,
		contextTokens: 3,
	};
	const valid = {
		childSessionId: "child-1",
		task: "map the repo",
		status: "completed",
		usage,
		durationMs: 42,
	};

	test("accepts a complete details shape", () => {
		expect(
			isDelegationRunDetails({
				...valid,
				roleName: "researcher",
				roleSource: "builtin",
				model: "provider/model",
				thinkingLevel: "high",
				activity: "reading",
			}),
		).toBe(true);
	});

	test("rejects a thinking level outside pi's closed set", () => {
		expect(isDelegationRunDetails({ ...valid, thinkingLevel: "turbo" })).toBe(false);
		expect(isDelegationRunDetails({ ...valid, thinkingLevel: "toString" })).toBe(false);
	});

	test("accepts historical outcomes and optional user cancellation metadata", () => {
		expect(isDelegationRunDetails(valid)).toBe(true);
		expect(isDelegationRunDetails({ ...valid, status: "aborted", abortReason: "user" })).toBe(true);
	});

	test("rejects a status outside the closed union", () => {
		expect(isDelegationRunDetails({ ...valid, status: "done" })).toBe(false);
	});

	test("rejects an empty usage object", () => {
		expect(isDelegationRunDetails({ ...valid, usage: {} })).toBe(false);
	});

	test("rejects a missing durationMs and non-numeric usage fields", () => {
		const { durationMs: _durationMs, ...noDuration } = valid;
		expect(isDelegationRunDetails(noDuration)).toBe(false);
		expect(isDelegationRunDetails({ ...valid, usage: { ...usage, cost: "0.01" } })).toBe(false);
	});

	test("rejects every optional display field when present with a non-string value", () => {
		for (const field of ["roleName", "roleSource", "model", "activity", "abortReason"]) {
			expect(isDelegationRunDetails({ ...valid, [field]: { malformed: true } })).toBe(false);
		}
	});
});

test("isLocalePreference accepts system and canonical BCP-47 tags only", () => {
	expect(isLocalePreference("system")).toBe(true);
	expect(isLocalePreference("de")).toBe(true);
	expect(isLocalePreference("pt-BR")).toBe(true);
	expect(isLocalePreference("pt-br")).toBe(false);
	expect(isLocalePreference("")).toBe(false);
	expect(isLocalePreference("not a tag")).toBe(false);
	expect(isLocalePreference(7)).toBe(false);
});

describe("firstPromptHead", () => {
	test("takes the first non-blank line, collapses whitespace and clamps on a code point", () => {
		expect(firstPromptHead("\n\n  Fix   the\tauth bug  \nmore")).toBe("Fix the auth bug");
		expect(firstPromptHead("x".repeat(500))?.length).toBe(FIRST_PROMPT_MAX_LENGTH);
		expect(firstPromptHead(`${"x".repeat(FIRST_PROMPT_MAX_LENGTH - 1)}😀`)).toBe(
			"x".repeat(FIRST_PROMPT_MAX_LENGTH - 1),
		);
		expect(clampToCodePoints("ab😀", 3)).toBe("ab");
		expect(clampToCodePoints("ab😀", 4)).toBe("ab😀");
		expect(firstPromptHead("")).toBeUndefined();
		expect(firstPromptHead(undefined)).toBeUndefined();
	});

	test("a skill block or /skill: command reads as its request or its name, a package reads as nothing", () => {
		const block = '<skill name="setting-up-a-project" location="/s/SKILL.md">\nbody\n</skill>';
		expect(firstPromptHead(`${block}\n\nAnd also the docs`)).toBe("And also the docs");
		expect(firstPromptHead(block)).toBe("/skill:setting-up-a-project");
		expect(firstPromptHead("/skill:setting-up-a-project And also the docs")).toBe(
			"And also the docs",
		);
		expect(firstPromptHead("/skill:setting-up-a-project")).toBe("/skill:setting-up-a-project");
		expect(firstPromptHead('<review scope="branch">\n<comment …>\n</review>')).toBeUndefined();
		expect(
			firstPromptHead('<review id="r1" branch="b" base="main@abc" comments="2">\n<comment …>'),
		).toBeUndefined();
		expect(firstPromptHead("<Button> loses focus after submit")).toBe(
			"<Button> loses focus after submit",
		);
		expect(firstPromptHead(`${"word ".repeat(2_000)}`)?.length).toBe(FIRST_PROMPT_MAX_LENGTH);
	});

	test("a /skill: command with only trailing whitespace reads as the skill name", () => {
		for (const text of ["/skill:x\n", "/skill:x \n\t ", "/skill:x\n\n"]) {
			expect(firstPromptHead(text)).toBe("/skill:x");
		}
		expect(firstPromptHead("/skill:x\n\n  build this")).toBe("build this");
	});

	test("firstPromptOfTexts skips control messages and texts without a head", () => {
		expect(
			firstPromptOfTexts([
				`${TODO_NUDGE_PREFIX}A TODO was added`,
				"",
				'<review scope="branch">\n<comment …>',
				"  The real prompt\nsecond line",
				"later",
			]),
		).toBe("The real prompt");
		expect(firstPromptOfTexts([])).toBeUndefined();
		expect(firstPromptOfTexts(['<review scope="branch">'])).toBeUndefined();
	});
});

describe("resource history vocabulary", () => {
	const command = (patch: Partial<Extract<ResourceRecord, { kind: "command" }>["summary"]>) =>
		({
			kind: "command",
			summary: {
				id: "c",
				sessionId: "s",
				name: "tests",
				command: "bun test",
				status: "completed",
				startedAt: 1_000,
				finishedAt: 2_000,
				exitCode: 0,
				...patch,
			},
		}) satisfies ResourceRecord;
	const subagent = (patch: Partial<Extract<ResourceRecord, { kind: "subagent" }>["summary"]>) =>
		({
			kind: "subagent",
			summary: {
				childSessionId: "child",
				parentSessionId: "s",
				task: "Explore",
				status: "completed",
				createdAt: new Date(5_000).toISOString(),
				...patch,
			},
		}) satisfies ResourceRecord;

	test("outcomes collapse owner statuses, and an interrupted run reads interrupted whatever it last reported", () => {
		expect(resourceOutcome(command({}))).toBe("done");
		expect(resourceOutcome(command({ exitCode: 1 }))).toBe("failed");
		expect(resourceOutcome(command({ status: "error", exitCode: 2 }))).toBe("failed");
		expect(resourceOutcome(command({ status: "stopped" }))).toBe("stopped");
		expect(resourceOutcome(command({ status: "stopping", interrupted: true }))).toBe("interrupted");
		expect(resourceOutcome(command({ status: "running" }))).toBeNull();
		expect(resourceOutcome(subagent({}))).toBe("done");
		expect(resourceOutcome(subagent({ status: "error" }))).toBe("failed");
		expect(resourceOutcome(subagent({ status: "aborted" }))).toBe("stopped");
		expect(resourceOutcome(subagent({ status: "running", interrupted: true }))).toBe("interrupted");
		expect(resourceOutcome(subagent({ status: "queued" }))).toBeNull();
	});

	test("live means a run the owner still reports in flight, never an interrupted one", () => {
		expect(isLiveResource(command({ status: "running" }))).toBe(true);
		expect(isLiveResource(command({ status: "stopping" }))).toBe(true);
		expect(isLiveResource(command({ status: "running", interrupted: true }))).toBe(false);
		expect(isLiveResource(command({}))).toBe(false);
		expect(isLiveResource(subagent({ status: "queued" }))).toBe(true);
		expect(isLiveResource(subagent({ status: "running", interrupted: true }))).toBe(false);
		expect(isLiveResource(subagent({ status: "aborted" }))).toBe(false);
	});

	test("an interrupted run goes on the wire with a terminal status an older client reads as stopped", () => {
		expect(interruptedResource(command({ status: "stopping" })).summary).toMatchObject({
			status: "stopped",
			interrupted: true,
		});
		expect(interruptedResource(command({ status: "error", exitCode: 1 })).summary).toMatchObject({
			status: "error",
			interrupted: true,
		});
		expect(interruptedResource(subagent({ status: "queued" })).summary).toMatchObject({
			status: "aborted",
			interrupted: true,
		});
		expect(resourceOutcome(interruptedResource(subagent({ status: "running" })))).toBe(
			"interrupted",
		);
	});

	test("tallies count settled runs by outcome and skip live ones", () => {
		const tally = tallyResources([
			command({}),
			command({ exitCode: 3 }),
			command({ status: "running" }),
			subagent({ status: "aborted" }),
			subagent({ status: "running", interrupted: true }),
		]);
		expect(tally).toEqual({ done: 1, failed: 1, stopped: 1, interrupted: 1 });
		expect(resourceTallyTotal(tally)).toBe(4);
	});

	test("records group into top-level runs under their outermost held ancestor", () => {
		const worker = subagent({ childSessionId: "worker" });
		const scout = subagent({ childSessionId: "scout", spawnedBy: "worker", depth: 2 });
		const grandchild = subagent({
			childSessionId: "deep",
			spawnedBy: "scout",
			depth: 3,
			status: "running",
		});
		const watch = command({ id: "watch", ownerSessionId: "scout" });
		const own = command({ id: "own" });
		const orphan = subagent({ childSessionId: "orphan", spawnedBy: "gone", depth: 2 });
		const lost = command({ id: "lost", ownerSessionId: "gone" });
		expect(resourceParentId(scout)).toBe("worker");
		expect(resourceParentId(watch)).toBe("scout");
		expect(resourceParentId(worker)).toBeUndefined();
		expect(resourceParentId(own)).toBeUndefined();
		const runs = resourceRuns([watch, own, worker, scout, grandchild, orphan, lost]);
		expect(runs.map((run) => [resourceRecordId(run.root), run.records.length, run.live])).toEqual([
			["worker", 4, true],
			["orphan", 1, false],
			["lost", 1, false],
		]);
		const cycle = resourceRuns([
			subagent({ childSessionId: "a", spawnedBy: "b" }),
			subagent({ childSessionId: "b", spawnedBy: "a" }),
		]);
		expect(cycle.reduce((sum, run) => sum + run.records.length, 0)).toBe(2);
	});

	test("history orders newest finish first, falls back to the start, and breaks ties by id", () => {
		expect(resourceHistoryCursor(command({}))).toEqual({ at: 2_000, id: "c" });
		expect(
			resourceHistoryCursor({
				kind: "command",
				summary: {
					id: "c",
					sessionId: "s",
					name: "dev",
					command: "bun run dev",
					status: "stopping",
					startedAt: 1_000,
					interrupted: true,
				},
			}),
		).toEqual({ at: 1_000, id: "c" });
		expect(resourceHistoryCursor(subagent({}))).toEqual({ at: 5_000, id: "child" });
		expect(resourceHistoryCursor(subagent({ finishedAt: 9_000 }))).toEqual({
			at: 9_000,
			id: "child",
		});
		const sorted = [
			{ at: 1, id: "a" },
			{ at: 3, id: "a" },
			{ at: 3, id: "b" },
			{ at: 2, id: "z" },
		].sort(compareResourceHistory);
		expect(sorted).toEqual([
			{ at: 3, id: "b" },
			{ at: 3, id: "a" },
			{ at: 2, id: "z" },
			{ at: 1, id: "a" },
		]);
	});
});

describe("parsePiPackageInput", () => {
	const source = (raw: string) => parsePiPackageInput(raw).source;

	test("pasted pi install lines, gallery and npm URLs and bare names become npm sources", () => {
		expect(parsePiPackageInput("pi install npm:@jals1212/pi-spaces")).toEqual({
			source: "npm:@jals1212/pi-spaces",
			local: false,
		});
		expect(parsePiPackageInput("`pi install -l npm:pi-plain@1.2.0`")).toEqual({
			source: "npm:pi-plain@1.2.0",
			local: true,
		});
		expect(parsePiPackageInput("pi install --local ./tools")).toEqual({
			source: "./tools",
			local: true,
		});
		expect(source("https://pi.dev/packages/@jals1212/pi-spaces")).toBe("npm:@jals1212/pi-spaces");
		expect(source("https://pi.dev/packages/bigpowers/?utm=x#install")).toBe("npm:bigpowers");
		expect(source("https://www.npmjs.com/package/@jals1212/pi-spaces")).toBe(
			"npm:@jals1212/pi-spaces",
		);
		expect(source("https://npmjs.com/package/@jals1212/pi-spaces/v/0.4.0")).toBe(
			"npm:@jals1212/pi-spaces@0.4.0",
		);
		expect(source("https://www.npmjs.com/package/%40jals1212%2Fpi-spaces")).toBe(
			"npm:@jals1212/pi-spaces",
		);
		expect(parsePiPackageInput("@jals1212/pi-spaces")).toEqual({
			source: "npm:@jals1212/pi-spaces",
			local: false,
			bareName: "@jals1212/pi-spaces",
		});
		expect(source("@jals1212/pi-spaces@0.4.0")).toBe("npm:@jals1212/pi-spaces@0.4.0");
		expect(parsePiPackageInput("  pi-spaces ")).toEqual({
			source: "npm:pi-spaces",
			local: false,
			bareName: "pi-spaces",
		});
	});

	test("pi's own sources, git URLs and paths pass through untouched", () => {
		for (const raw of [
			"npm:@jals1212/pi-spaces",
			"git:github.com/acme/pi-tools@v2",
			"https://github.com/acme/pi-tools.git",
			"ssh://git@github.com/acme/pi-tools",
			"/abs/pi/tools",
			"~/pi/tools",
			"./tools",
			"tools/sub",
			"file:///tmp/tools",
			"spaces.ts",
			"builtin:mcp",
		]) {
			expect(parsePiPackageInput(raw)).toEqual({ source: raw, local: false });
		}
		expect(source("")).toBe("");
		expect(source("pi install")).toBe("");
	});

	test("a pasted command keeps a quoted source whole and names nothing when it is ambiguous", () => {
		expect(parsePiPackageInput('pi install "npm:foo"')).toEqual({
			source: "npm:foo",
			local: false,
		});
		expect(parsePiPackageInput("pi install -l './my tools'")).toEqual({
			source: "./my tools",
			local: true,
		});
		expect(parsePiPackageInput('"npm:foo"')).toEqual({ source: "npm:foo", local: false });
		expect(parsePiPackageInput("pi install ./my\\ tools")).toEqual({
			source: "./my tools",
			local: false,
		});
		expect(source('pi install "./say \\"hi\\" tools"')).toBe('./say "hi" tools');
		expect(source("pi install 'a\\b'")).toBe("a\\b");
		expect(source("pi install a b")).toBe("");
		expect(source("pi install --local")).toBe("");
		expect(source('"unbalanced')).toBe('"unbalanced');
	});

	test("never throws on a half-typed or malformed URL", () => {
		for (const raw of [
			"https://pi.dev/packages/%",
			"https://www.npmjs.com/package/%E0%A4%A",
			"https://pi.dev/packages/%zz",
			"https://",
			"http://[::1",
			"https://example.com/%",
		]) {
			expect(() => parsePiPackageInput(raw)).not.toThrow();
			expect(source(raw)).toBe(raw);
		}
	});
});

describe("font settings", () => {
	test("family refs are a bundled role or a safe family name", () => {
		expect(isFontFamilyRef({ builtin: "code" })).toBe(true);
		expect(isFontFamilyRef({ name: "Fira Code" })).toBe(true);
		expect(isFontFamilyRef({ builtin: "brand" })).toBe(false);
		expect(isFontFamilyRef({ name: " Fira Code" })).toBe(false);
		expect(isFontFamilyRef({ name: 'Fira"; color: red' })).toBe(false);
		expect(isFontFamilyRef({ name: "a".repeat(129) })).toBe(false);
		expect(isFontFamilyRef({ name: "Fira Code", builtin: "code" })).toBe(false);
	});

	test("a choice holds an optional family and at most eight distinct fallbacks", () => {
		expect(isFontChoice(DEFAULT_CONFIG.codeFont)).toBe(true);
		expect(
			isFontChoice({ family: { name: "Fira Code" }, fallbacks: [{ name: "MesloLGS NF" }] }),
		).toBe(true);
		expect(isFontChoice({ family: null, fallbacks: [{ name: "A" }, { name: "A" }] })).toBe(false);
		expect(
			isFontChoice({
				family: null,
				fallbacks: Array.from({ length: 9 }, (_, index) => ({ name: `F${index}` })),
			}),
		).toBe(false);
		expect(isFontChoice({ family: "Fira Code", fallbacks: [] })).toBe(false);
	});

	test("font settings normalize field by field to their own defaults", () => {
		const settings = {
			interfaceFont: { family: { builtin: "code" as const }, fallbacks: [] },
			codeFont: { family: { name: "Fira Code" }, fallbacks: [{ name: "MesloLGS NF" }] },
			codeFontSize: 15,
			terminalFontSize: 18,
			codeLigatures: true,
			fontWeightOffset: -30,
		};
		expect(normalizeFontSettings({ ...settings, theme: "dark" })).toEqual(settings);
		expect(
			normalizeFontSettings({
				interfaceFont: { family: "Inter" },
				codeFont: settings.codeFont,
				codeFontSize: 99,
				terminalFontSize: 99,
				codeLigatures: "yes",
				fontWeightOffset: 15,
			}),
		).toEqual({ ...normalizeFontSettings(DEFAULT_CONFIG), codeFont: settings.codeFont });
		expect(normalizeFontSettings(null)).toEqual(normalizeFontSettings(DEFAULT_CONFIG));
		expect(hasControlCharacter("Fira\u0007Code")).toBe(true);
		expect(hasControlCharacter("Fira Code")).toBe(false);
	});

	test("code size and weight offset are bounded integers", () => {
		expect(isCodeFontSize(CODE_FONT_SIZE.default)).toBe(true);
		expect(isCodeFontSize(9)).toBe(false);
		expect(isCodeFontSize(13.5)).toBe(false);
		expect(isFontWeightOffset(-70)).toBe(true);
		expect(isFontWeightOffset(130)).toBe(true);
		expect(isFontWeightOffset(15)).toBe(false);
		expect(isFontWeightOffset(140)).toBe(false);
	});

	test("the terminal size is a bounded integer or null, and anything else follows the code size", () => {
		expect(isTerminalFontSize(TERMINAL_FONT_SIZE.min)).toBe(true);
		expect(isTerminalFontSize(TERMINAL_FONT_SIZE.max)).toBe(true);
		expect(isTerminalFontSize(null)).toBe(false);
		expect(DEFAULT_CONFIG.terminalFontSize).toBeNull();
		const { terminalFontSize: _absent, ...older } = DEFAULT_CONFIG;
		expect(normalizeFontSettings(older).terminalFontSize).toBeNull();
		expect(normalizeFontSettings({ terminalFontSize: 18 }).terminalFontSize).toBe(18);
		for (const value of [null, 9, 25, 13.5, "18", Number.NaN, {}]) {
			expect(normalizeFontSettings({ terminalFontSize: value }).terminalFontSize).toBeNull();
		}
		expect(normalizeFontSettings({ codeFontSize: 15, terminalFontSize: 25 })).toMatchObject({
			codeFontSize: 15,
			terminalFontSize: null,
		});
	});
});

describe("template names", () => {
	const deviceNames = [
		"CON",
		"con",
		"CON.notes",
		"con .notes",
		"NUL ",
		"nul.tar.gz",
		"PRN",
		"AUX",
		"COM1",
		"com9",
		"LPT1",
		"lpt9",
		"COM¹",
		"lpt²",
		"Lpt³.txt",
	];

	for (const name of deviceNames) {
		test(`${JSON.stringify(name)} is a Windows device name and not a template name`, () => {
			expect(isWindowsDeviceName(name)).toBe(true);
			expect(isValidTemplateName(name)).toBe(false);
		});
	}

	for (const name of ["../x", "a/b", "a\\b", ".hidden", "", "a:b", ":b", "a:", "a\0b"]) {
		test(`rejects ${JSON.stringify(name)}`, () => {
			expect(isValidTemplateName(name)).toBe(false);
		});
	}

	for (const name of [
		"greet",
		"My_Template-2",
		"a",
		"foo.bar",
		"my template",
		"COM0",
		"COM10",
		"LPT10",
		"conductor",
		"nulled",
		"report.con",
		"con-notes",
	]) {
		test(`accepts ${JSON.stringify(name)}`, () => {
			expect(isWindowsDeviceName(name)).toBe(false);
			expect(isValidTemplateName(name)).toBe(true);
		});
	}
});
