import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDetails, TranscriptBuilder, tempDir, writeSession } from "../test/builders.ts";
import { type Call, rd, sessionOf, sh } from "../test/calls.ts";
import { corpusId, writeInsightsCorpus } from "../test/corpus.ts";
import { placeByFolder, statsOver } from "../test/stats.ts";
import type { ProjectOverviewResult, SessionsListScope } from "./core.ts";
import { type StatsInput, statsScope } from "./crossSession.ts";
import { listSessionFiles } from "./discovery.ts";
import {
	buildFindingsList,
	FINDINGS_TALLY,
	parseTallies,
	setFindingHidden,
	tallyOf,
} from "./findings.ts";
import { buildSessionsList } from "./list.ts";
import { buildProjectOverview } from "./projectOverview.ts";
import { JsonStore } from "./store.ts";
import { buildUsage } from "./usage.ts";

const root = tempDir("project-overview");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const P1: SessionsListScope = { kind: "project", projectId: "p1" };
const NOW = new Date(2026, 11, 5, 12).getTime();
const day = (date: number) => new Date(2026, 10, date, 10).getTime();

const corpusDir = join(root, "corpus");
writeInsightsCorpus(corpusDir);

function inProject(projectId: string) {
	return (cwd: string) => {
		const placement = placeByFolder(cwd);
		return placement?.projectId === projectId ? placement : null;
	};
}

/** The corpus' Alpha project (six sessions, Nov 3–8) with a digest store that counts `ensure` calls. */
async function alpha(budgetMs = 60_000) {
	const stats = await statsOver(await listSessionFiles(join(corpusDir, "sessions")), {
		place: inProject("p1"),
		budgetMs,
	});
	let ensured = 0;
	const ensure = stats.input.digests.ensure.bind(stats.input.digests);
	stats.input.digests.ensure = (summaries, budget) => {
		ensured += 1;
		return ensure(summaries, budget);
	};
	return { ...stats, ensured: () => ensured };
}

function overviewOf(
	input: StatsInput,
	store: JsonStore,
	scope: SessionsListScope = P1,
	budgetMs?: number,
) {
	return buildProjectOverview(
		{ ...input, ...(budgetMs === undefined ? {} : { budgetMs }), store, now: () => NOW },
		input.index.state(),
		{ scope },
	);
}

async function untilHeavy(run: () => Promise<ProjectOverviewResult>) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const result = await run();
		if (result.heavy) return { ...result, heavy: result.heavy };
		await Bun.sleep(10);
	}
	throw new Error("the heavy part never arrived");
}

test("a rewind only contributes usage recorded after its inherited prefix", async () => {
	const dir = join(root, "rewind-usage");
	const source = new TranscriptBuilder({ id: "rewind-source", cwd: "/work/a", start: day(20) });
	source.user("First prompt");
	source.assistant({ text: "First reply" });
	const boundary = source.entry({
		type: "custom_message",
		customType: "subagent-completion",
		details: runDetails("inherited-child", "completed", { tokens: 10, cost: 0.04 }),
	});
	const [headerLine, ...prefix] = source.text().trimEnd().split("\n");
	source.user("Second prompt");
	source.assistant({ text: "Second reply" });
	const sourceFile = writeSession(dir, "sessions", source);
	const forkHeader = {
		...JSON.parse(headerLine ?? "{}"),
		id: "rewind-fork",
		parentSession: sourceFile,
		rewindPrefixEnd: boundary,
	};
	const forkFile = join(dir, "sessions", "rewind-fork.jsonl");
	writeFileSync(forkFile, [JSON.stringify(forkHeader), ...prefix, ""].join("\n"));

	const readUsage = async () => {
		const { input, index } = await statsOver([sourceFile, forkFile]);
		const result = await overviewOf(input, new JsonStore(join(dir, "store")));
		const scope = await statsScope(input, index.state());
		return {
			overview: result.usage.all,
			totals: (await buildUsage(input, scope.ready)).totals,
			fork: scope.rows.find((row) => row.sessionId === "rewind-fork"),
		};
	};
	const copied = await readUsage();
	expect(copied.fork?.tokens.value?.total).toBe(46);
	expect(copied.overview.tokens.value?.total).toBe(92);
	expect(copied.totals.tokens.value?.total).toBe(92);
	expect(copied.overview.models[0]?.calls.value).toBe(2);
	expect(copied.overview.outside.value?.cost).toBeCloseTo(0.04);
	expect(copied.totals.outside.value?.cost).toBeCloseTo(0.04);

	const newEntries = source
		.text()
		.trimEnd()
		.split("\n")
		.slice(prefix.length + 1);
	appendFileSync(forkFile, `${newEntries.join("\n")}\n`);
	const continued = await readUsage();
	expect(continued.fork?.tokens.value?.total).toBe(92);
	expect(continued.overview.tokens.value?.total).toBe(138);
	expect(continued.totals.tokens.value?.total).toBe(138);
	expect(continued.overview.cost.value).toBeCloseTo(0.03);
	expect(continued.totals.cost.value).toBeCloseTo(0.03);
	expect(continued.overview.models[0]?.calls.value).toBe(3);
});

describe("project.overview: the cheap part", () => {
	test("the usage reads the summaries taken with the rows, not ones the index replaced while the digests were awaited", async () => {
		const { input } = await alpha(0);
		const store = new JsonStore(join(root, "snapshot"));
		const before = await overviewOf(input, store);
		const summaryOf = input.index.summaryOf.bind(input.index);
		const ensure = input.digests.ensure.bind(input.digests);
		input.digests.ensure = (summaries, budget) => {
			input.index.summaryOf = () => undefined;
			return ensure(summaries, budget);
		};
		try {
			const during = await overviewOf(input, store);
			expect(during.recent.map((row) => row.sessionId)).toEqual(
				before.recent.map((row) => row.sessionId),
			);
			expect(during.usage).toEqual(before.usage);
			expect(during.usage.all.sessions.value).toBe(before.recent.length > 0 ? 6 : 0);
		} finally {
			input.index.summaryOf = summaryOf;
			input.digests.ensure = ensure;
		}
	});

	test("the newest rows and the usage by start day over thirty days and all time, before any digest", async () => {
		const { input, builds } = await alpha(0);
		const store = new JsonStore(join(root, "cheap"));
		const result = await overviewOf(input, store);
		expect(result.heavy).toBeNull();
		expect(result.digests.total).toBe(6);
		expect(result.digests.ready).toBeLessThan(6);
		expect(builds()).toBeLessThan(6);
		expect(result.recent.map((row) => row.sessionId)).toEqual(
			[6, 5, 4, 3, 2].map((n) => corpusId(n)),
		);
		expect(result.sessions.map((ref) => ref.sessionId)).toEqual(
			[6, 5, 4, 3, 2, 1].map((n) => corpusId(n)),
		);

		const { recent, all } = result.usage;
		expect(recent.countedBy).toBe("startDay");
		expect(recent.days).toHaveLength(30);
		expect([recent.days[0], recent.days.at(-1)]).toEqual(["2026-11-06", "2026-12-05"]);
		expect(recent.perDay.sessions.slice(0, 4)).toEqual([1, 1, 1, 0]);
		expect(recent.perDay.sessions.reduce((sum, value) => sum + value, 0)).toBe(3);
		expect(recent.sessions).toEqual({ value: 3, origin: "counted" });
		expect(all.sessions).toEqual({ value: 6, origin: "counted" });

		const { rows } = await buildSessionsList(input, input.index.state());
		const windowStart = new Date(2026, 10, 6).getTime();
		const started = rows.filter((row) => (row.start.value ?? 0) >= windowStart);
		const tokens = (list: typeof rows) =>
			list.reduce((sum, row) => sum + (row.tokens.value?.total ?? 0), 0);
		const cost = (list: typeof rows) => list.reduce((sum, row) => sum + (row.cost.value ?? 0), 0);
		expect(started).toHaveLength(3);
		expect(recent.tokens.origin).toBe("recorded");
		expect(recent.tokens.value?.total).toBe(tokens(started));
		expect(recent.perDay.tokens.reduce((sum, value) => sum + value, 0)).toBe(tokens(started));
		expect(recent.cost.value).toBeCloseTo(cost(started), 9);
		expect(all.tokens.value?.total).toBe(tokens(rows));
		expect(all.cost).toEqual({ value: expect.closeTo(cost(rows), 9), origin: "recorded" });
		expect(recent.headline).toBe("cost");
		expect(recent.outside).toEqual({ value: { cost: 0, tokens: 0 }, origin: "recorded" });
		expect(all.outside.value?.cost).toBeCloseTo(0.42, 9);
		expect(all.models).toEqual([
			{
				model: "anthropic/claude-test",
				calls: { value: 34, origin: "counted" },
				share: { value: 1, origin: "counted" },
			},
		]);
		expect(all.others).toBeNull();
	});

	test("a project without recorded cost on every session reads partially recorded, with each model's share of calls", async () => {
		const { input } = await statsOver(await listSessionFiles(join(corpusDir, "sessions")), {
			place: inProject("p2"),
		});
		const result = await overviewOf(input, new JsonStore(join(root, "beta")), {
			kind: "project",
			projectId: "p2",
		});
		const { all } = result.usage;
		expect(all.cost.origin).toBe("partiallyRecorded");
		expect(all.headline).toBe("cost");
		expect(all.models.map((share) => [share.model, share.calls.value])).toEqual([
			["anthropic/claude-test", 2],
			["claude-bridge/opus", 1],
		]);
		expect(all.models[0]?.share.value).toBeCloseTo(2 / 3, 9);
	});

	test("past three models the rest are summed, and a session out of the window still counts all time", async () => {
		const dir = join(root, "models");
		const files = ["m1", "m2", "m3", "m4"].map((model, at) =>
			writeSession(
				dir,
				model,
				sessionOf(
					model,
					[{ prompt: `task ${model}`, calls: [rd("a"), rd("b")].slice(0, 2 - (at % 2)) }],
					{
						start: at === 3 ? day(1) : day(20 + at),
						model,
						cost: 0.01,
					},
				),
			),
		);
		const { input } = await statsOver(files, { place: inProject("p1") });
		const result = await overviewOf(input, new JsonStore(join(dir, "data")));
		const { recent, all } = result.usage;
		expect(all.models.map((share) => [share.model, share.calls.value])).toEqual([
			["anthropic/claude-test", 4],
			["anthropic/m1", 2],
			["anthropic/m3", 2],
		]);
		expect(all.others).toEqual({
			models: 2,
			calls: { value: 2, origin: "counted" },
			share: { value: 2 / 10, origin: "counted" },
		});
		expect(recent.sessions.value).toBe(3);
		expect(all.sessions.value).toBe(4);
	});
});

describe("project.overview: the heavy part", () => {
	test("is null until every session has a digest, then composed from one scope snapshot", async () => {
		const { input, ensured } = await alpha(0);
		const store = new JsonStore(join(root, "heavy"));
		const first = await overviewOf(input, store);
		expect(first.heavy).toBeNull();
		expect(ensured()).toBe(1);
		const result = await untilHeavy(() => overviewOf(input, store));
		expect(result.digests).toEqual({ ready: 6, total: 6, stale: 0 });

		const { findings, hotspots, patterns, ab } = result.heavy;
		expect(findings.top.map((finding) => [finding.id, finding.severity])).toEqual([
			["command:bun test", "error"],
			["skills:never", "warning"],
			["outliers:cost", "warning"],
		]);
		expect(findings.top[0]?.worked?.session).toBe(3);
		expect(Object.keys(findings.top[0] ?? {})).not.toContain("hidden");
		expect(Object.keys(findings.top[0] ?? {})).not.toContain("quote");
		const list = await buildFindingsList({ ...input, store }, input.index.state());
		expect(findings.tally).toEqual(tallyOf(list.findings));
		expect(findings.tally).toEqual({ total: 6, error: 1, warning: 3, info: 2 });
		for (const finding of findings.top)
			for (const index of finding.sessions)
				expect(result.sessions[index]?.sessionId).toBe(list.sessions[index]?.sessionId ?? "");

		expect(hotspots.top.map((file) => [file.path, file.touches.value, file.action])).toEqual([
			["src/app.ts", 6, "review"],
			["src/parser.ts", 6, "hub"],
			["package.json", 1, "none"],
		]);
		expect(hotspots.action?.path).toBe("src/app.ts");
		expect(patterns).toEqual({
			transition: { source: "read", target: "test", count: 3, share: 0.5, sourceTransitions: 6 },
			transitions: 22,
			recovery: { recovered: 6, failures: 6, share: 1, steps: 3 },
		});
		expect(ab.a).toEqual({ key: "anthropic/claude-test", sessions: 6 });
		expect(ab.b).toEqual({ key: "", sessions: 0 });
		expect(ab.metrics.map((metric) => [metric.id, metric.verdict])).toEqual([
			["failedShare", "noData"],
			["toolCalls", "noData"],
		]);
		expect(Object.keys(ab.metrics[0] ?? {})).not.toContain("sampleA");

		const asked = ensured();
		const again = await overviewOf(input, store);
		expect(ensured()).toBe(asked + 1);
		expect(JSON.stringify(again)).toBe(JSON.stringify(result));
	});

	test("a complete project answer remembers its visible tally; a hidden finding leaves both", async () => {
		const { input } = await alpha();
		const store = new JsonStore(join(root, "remember"));
		await overviewOf(input, store);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toEqual([
			{ projectId: "p1", total: 6, error: 1, warning: 3, info: 2, at: NOW },
		]);
		await setFindingHidden(store, { id: "command:bun test", hidden: true });
		const hidden = await overviewOf(input, store);
		expect(hidden.heavy?.findings.top.map((finding) => finding.id)).not.toContain(
			"command:bun test",
		);
		expect(hidden.heavy?.findings.tally).toEqual({ total: 5, error: 0, warning: 3, info: 2 });
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects[0]?.total).toBe(5);
		const text = readFileSync(join(root, "remember", FINDINGS_TALLY), "utf8");
		expect(text).not.toContain("bun test");
		await overviewOf(input, store, { kind: "all" });
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toHaveLength(1);
	});

	test("a growing session's previous digest counts: the heavy part stays while its new revision is built", async () => {
		const dir = join(root, "growing");
		const files = [1, 2].map((n) =>
			writeSession(dir, `s${n}`, sessionOf(`s${n}`, [{ prompt: `task ${n}`, calls: [rd("a")] }])),
		);
		const { input, index } = await statsOver(files, { place: inProject("p1") });
		const store = new JsonStore(join(dir, "data"));
		expect((await overviewOf(input, store)).heavy).not.toBeNull();
		const file = files[0] ?? "";
		const last = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1) ?? "{}");
		appendFileSync(
			file,
			`${JSON.stringify({
				type: "message",
				id: "grown",
				parentId: last.id,
				timestamp: new Date(Date.parse(last.timestamp) + 60_000).toISOString(),
				message: { role: "user", content: "One more thing", timestamp: Date.now() },
			})}\n`,
		);
		await index.ensureFresh(10_000, { fresh: true });
		const result = await overviewOf(input, store, P1, 0);
		expect(result.digests).toEqual({ ready: 2, total: 2, stale: 1 });
		expect(result.heavy).not.toBeNull();
	});

	test("the default comparison's headline puts distinguishable metrics first", async () => {
		const dir = join(root, "slices");
		const calls = (failed: number): Call[] =>
			Array.from({ length: 10 }, (_, at) => (at < failed ? sh("bun test", true) : rd(`f${at}`)));
		const files: string[] = [];
		for (let k = 0; k < 4; k++)
			files.push(
				writeSession(
					dir,
					`a${k}`,
					sessionOf(`a${k}`, [{ prompt: `fix ${k}`, calls: calls(3) }], {
						start: day(1 + k),
						model: "claude-a",
						cost: 0.1,
					}),
				),
				writeSession(
					dir,
					`b${k}`,
					sessionOf(`b${k}`, [{ prompt: `docs ${k}`, calls: calls(0) }], {
						start: day(11 + k),
						model: "claude-b",
						cost: 0,
					}),
				),
			);
		const { input } = await statsOver(files, { place: inProject("p1") });
		const result = await overviewOf(input, new JsonStore(join(dir, "data")));
		const ab = result.heavy?.ab;
		expect(ab?.a).toEqual({ key: "anthropic/claude-a", sessions: 4 });
		expect(ab?.b).toEqual({ key: "anthropic/claude-b", sessions: 4 });
		expect(ab?.metrics[0]).toMatchObject({ id: "failedShare", verdict: "better" });
		expect(ab?.metrics).toHaveLength(2);
		expect(ab?.distinguishable).toBeGreaterThanOrEqual(1);
		const apart = (ab?.metrics ?? []).map(
			(metric) =>
				metric.low !== null && metric.high !== null && (metric.low > 0 || metric.high < 0),
		);
		expect(apart).toEqual([...apart].sort((x, y) => Number(y) - Number(x)));
	});

	test("an aborted signal stops the heavy part at its next stage with the reason", async () => {
		const { input } = await alpha();
		const controller = new AbortController();
		const reason = new Error("switched off");
		controller.abort(reason);
		await expect(
			buildProjectOverview(
				{ ...input, store: new JsonStore(join(root, "aborted")), signal: controller.signal },
				input.index.state(),
				{ scope: P1 },
			),
		).rejects.toBe(reason);
	});
});
