import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../test/builders.ts";
import { writeInsightsCorpus } from "../test/corpus.ts";
import { placeByFolder, statsOver } from "../test/stats.ts";
import { listSessionFiles } from "./discovery.ts";
import {
	buildFindingsList,
	FINDINGS_TALLY,
	parseTallies,
	rememberTally,
	setFindingHidden,
} from "./findings.ts";
import {
	buildFindingsCount,
	parseFindingsCountParams,
	refreshFindingsTallies,
} from "./findingsCount.ts";
import { SessionIndex } from "./sessionIndex.ts";
import { JsonStore } from "./store.ts";

const root = tempDir("findings-count");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const ALPHA_TALLY = { total: 6, error: 1, warning: 3, info: 2 };
const P1 = { projectId: "p1" };

const corpusDir = join(root, "corpus");
writeInsightsCorpus(corpusDir);
const files = await listSessionFiles(join(corpusDir, "sessions"));

function inProject(projectId: string) {
	return (cwd: string) => {
		const placement = placeByFolder(cwd);
		return placement?.projectId === projectId ? placement : null;
	};
}

/** Alpha's sessions with a fresh, cold digest store whose builds are counted. */
async function alpha(options: { index?: SessionIndex } = {}) {
	return statsOver(files, { place: inProject("p1"), ...options });
}

function storeAt(name: string) {
	return new JsonStore(join(root, name));
}

describe("findings.count", () => {
	test("answers nothing remembered as zero and never builds a digest while they are cold", async () => {
		const { input, builds } = await alpha();
		const store = storeAt("cold");
		expect(await buildFindingsCount({ ...input, store }, P1)).toEqual({
			apiVersion: 12,
			count: 0,
			tone: "info",
			tally: { total: 0, error: 0, warning: 0, info: 0 },
			remembered: false,
			at: null,
		});
		await Bun.sleep(20);
		expect(builds()).toBe(0);
	});

	test("answers the tally a complete findings.list remembered, without building a digest", async () => {
		const store = storeAt("remembered");
		const warm = await alpha();
		await buildFindingsList(
			{ ...warm.input, store, projectId: "p1", now: () => T0 },
			{
				phase: "ready",
				indexed: 8,
				total: 8,
			},
		);
		const cold = await alpha();
		const counted = await buildFindingsCount({ ...cold.input, store, now: () => T0 + 1 }, P1);
		expect(counted).toEqual({
			apiVersion: 12,
			count: 6,
			tone: "error",
			tally: ALPHA_TALLY,
			remembered: true,
			at: T0,
		});
		await Bun.sleep(20);
		expect(cold.builds()).toBe(0);
		expect(await buildFindingsCount({ ...cold.input, store }, { projectId: "p2" })).toMatchObject({
			count: 0,
			remembered: false,
			at: null,
		});
	});

	test("a cold index answers what is remembered and starts no indexing", async () => {
		const store = storeAt("cold-index");
		await rememberTally(store, "p1", ALPHA_TALLY, T0);
		let listed = 0;
		const index = new SessionIndex({
			sessionFiles: async () => {
				listed += 1;
				return files;
			},
			childTranscriptDirs: async () => [],
		});
		const { input, builds } = await alpha({ index });
		expect(await buildFindingsCount({ ...input, store }, P1)).toMatchObject({
			count: 6,
			remembered: true,
			at: T0,
		});
		await Bun.sleep(20);
		expect([listed, builds()]).toEqual([0, 0]);
	});

	test("warm digests answer at once, without the remembered value, and refresh it", async () => {
		const store = storeAt("warm");
		await rememberTally(store, "p1", { total: 1, error: 0, warning: 0, info: 1 }, T0);
		const { input, builds } = await alpha();
		await buildFindingsList({ ...input, store }, input.index.state());
		const built = builds();
		const counted = await buildFindingsCount({ ...input, store, now: () => T0 + 5 }, P1);
		expect(counted).toMatchObject({ count: 6, tone: "error", remembered: false, at: T0 + 5 });
		expect(builds()).toBe(built);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toEqual([
			{ projectId: "p1", ...ALPHA_TALLY, at: T0 + 5 },
		]);
	});

	test("an incomplete findings.list, or one over every project, remembers nothing", async () => {
		const store = storeAt("incomplete");
		const { input } = await statsOver(files, { place: inProject("p1"), budgetMs: 0 });
		const early = await buildFindingsList(
			{ ...input, store, projectId: "p1" },
			input.index.state(),
		);
		expect(early.digests.ready).toBeLessThan(early.digests.total);
		const all = await statsOver(files);
		await buildFindingsList({ ...all.input, store }, all.input.index.state());
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toEqual([]);
	});

	test("hiding a finding recomputes the warm remembered projects and leaves the cold ones", async () => {
		const store = storeAt("hide");
		const { input } = await alpha();
		await buildFindingsList(
			{ ...input, store, projectId: "p1", now: () => T0 },
			input.index.state(),
		);
		await rememberTally(store, "p2", { total: 2, error: 0, warning: 1, info: 1 }, T0);
		const beta = await statsOver(files, { place: inProject("p2") });
		await setFindingHidden(store, { id: "command:bun test", hidden: true });
		await refreshFindingsTallies(
			store,
			(projectId) => (projectId === "p1" ? input : beta.input),
			undefined,
			() => T0 + 10,
		);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toEqual([
			{ projectId: "p1", total: 5, error: 0, warning: 3, info: 2, at: T0 + 10 },
			{ projectId: "p2", total: 2, error: 0, warning: 1, info: 1, at: T0 },
		]);
		expect(beta.builds()).toBe(0);
	});

	test("the document holds numbers and times only, for the fifty most recent projects", async () => {
		const store = storeAt("bounded");
		for (let n = 0; n < 55; n++)
			await rememberTally(
				store,
				`project-${n}`,
				{ total: n, error: 0, warning: n, info: 0 },
				T0 + n,
			);
		const { projects } = await store.read(FINDINGS_TALLY, parseTallies);
		expect(projects).toHaveLength(50);
		expect(projects[0]).toEqual({
			projectId: "project-54",
			total: 54,
			error: 0,
			warning: 54,
			info: 0,
			at: T0 + 54,
		});
		expect(projects.at(-1)?.projectId).toBe("project-5");
		const written = JSON.parse(readFileSync(join(root, "bounded", FINDINGS_TALLY), "utf8"));
		for (const entry of written.projects)
			expect(Object.keys(entry).sort()).toEqual([
				"at",
				"error",
				"info",
				"projectId",
				"total",
				"warning",
			]);
		expect(
			parseTallies({
				projects: [
					{ projectId: "a", total: 1, error: 1, warning: 0, info: 0, at: 1 },
					{ projectId: "b", total: -1, error: 0, warning: 0, info: 0, at: 2 },
					{ projectId: "c", total: 1, error: 0, warning: 0, info: 1, at: "x" },
					{ projectId: "", total: 0, error: 0, warning: 0, info: 0, at: 3 },
					"nonsense",
				],
			}),
		).toEqual({ projects: [{ projectId: "a", total: 1, error: 1, warning: 0, info: 0, at: 1 }] });
		expect(parseTallies(undefined)).toEqual({ projects: [] });
	});

	test("an unchanged tally is rewritten only once its time is a quarter of an hour old", async () => {
		const store = storeAt("rewrite");
		await rememberTally(store, "p1", ALPHA_TALLY, T0);
		await rememberTally(store, "p1", ALPHA_TALLY, T0 + 60_000);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects[0]?.at).toBe(T0);
		await rememberTally(store, "p1", ALPHA_TALLY, T0 + 16 * 60_000);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects[0]?.at).toBe(T0 + 16 * 60_000);
		await rememberTally(store, "p1", { ...ALPHA_TALLY, total: 5, info: 1 }, T0 + 17 * 60_000);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects[0]).toMatchObject({
			total: 5,
			at: T0 + 17 * 60_000,
		});
	});

	test("malformed params reject", () => {
		for (const params of [
			undefined,
			null,
			{},
			{ projectId: "" },
			{ projectId: 3 },
			{ projectId: "x".repeat(401) },
		])
			expect(() => parseFindingsCountParams(params)).toThrow("Invalid findings.count params");
		expect(parseFindingsCountParams({ projectId: "p1", extra: true })).toEqual({ projectId: "p1" });
	});

	test("an aborted store writes no refreshed tally and the answer rejects with its reason", async () => {
		const controller = new AbortController();
		const reason = new Error("switched off");
		const store = new JsonStore(join(root, "aborted"), { signal: controller.signal });
		const { input } = await alpha();
		await buildFindingsList({ ...input, store }, input.index.state());
		controller.abort(reason);
		await expect(buildFindingsCount({ ...input, store }, P1)).rejects.toBe(reason);
		expect((await store.read(FINDINGS_TALLY, parseTallies)).projects).toEqual([]);
	});
});
