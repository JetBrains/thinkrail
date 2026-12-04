import { describe, expect, test } from "bun:test";
import { DEFAULT_LIST_VIEW, type ListViewState, readListViewState } from "./viewState";

const PICK = {
	sessionId: "s1",
	title: "Fix the parser",
	firstPrompt: null,
	start: 1_700_000_000_000,
	calls: 9,
	labels: ["good"],
};

const SAVED: ListViewState = {
	byDay: true,
	results: true,
	search: "tool:bash",
	scope: "all",
	sort: { key: "cost", direction: "asc" },
	toggled: ["project:p2"],
	label: "good",
	filter: { label: "Cache misses", ids: ["s1", "s2"] },
	picks: [PICK],
	stats: {
		hotspotSort: "changes",
		hotspotLayout: "tree",
		usage: { metric: "tokens", by: "project", withOutside: false, tab: "skills" },
		sequences: "errors",
		slices: { by: "label", a: "good", b: "" },
	},
};

describe("the list's saved view", () => {
	test("reads back what it saved", () => {
		expect(readListViewState(JSON.parse(JSON.stringify(SAVED)))).toEqual(SAVED);
	});

	test("nothing saved, or not an object, is today's view", () => {
		for (const value of [undefined, null, 3, "insights", []])
			expect(readListViewState(value)).toEqual(DEFAULT_LIST_VIEW);
		expect(DEFAULT_LIST_VIEW.byDay).toBe(false);
	});

	test("a field of the wrong shape falls back alone; the others stay", () => {
		const read = readListViewState({
			...SAVED,
			byDay: "yes",
			scope: 7,
			sort: { key: "price", direction: "asc" },
			toggled: ["project:p2", 4],
			filter: { label: "x" },
			picks: [PICK, { title: "no id" }, { sessionId: "s2", labels: "bad", start: "soon" }],
			stats: {
				...SAVED.stats,
				usage: { metric: "money", by: "project", withOutside: "yes", tab: "skills" },
				slices: { by: "colour", a: 3, b: "x" },
			},
		});
		expect(read.byDay).toBe(false);
		expect(read.scope).toBe("project");
		expect(read.sort).toEqual({ key: "start", direction: "asc" });
		expect(read.toggled).toEqual(["project:p2"]);
		expect(read.filter).toBeNull();
		expect(read.search).toBe("tool:bash");
		expect(read.picks).toEqual([
			PICK,
			{ sessionId: "s2", title: null, firstPrompt: null, start: null, calls: null, labels: [] },
		]);
		expect(read.stats.hotspotLayout).toBe("tree");
		expect(read.stats.usage).toEqual({
			metric: null,
			by: "project",
			withOutside: true,
			tab: "skills",
		});
		expect(read.stats.slices).toEqual({ by: "model", a: null, b: "x" });
	});

	test("search results come back only with something to search", () => {
		expect(readListViewState({ results: true, search: "  " }).results).toBe(false);
		expect(readListViewState({ results: true, search: "lint" }).results).toBe(true);
	});
});
