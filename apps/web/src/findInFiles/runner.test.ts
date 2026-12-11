import { beforeEach, expect, mock, test } from "bun:test";
import type { TextSearchBatch, WsParams } from "@thinkrail/contracts";
import { TEXT_SEARCH_LIMITS, WS_CHANNELS } from "@thinkrail/contracts";

const requests: WsParams<"search.text">[] = [];
const subscriptions = new Map<string, (data: unknown) => void>();
let answer: (params: WsParams<"search.text">) => Promise<{ seq: number; superseded?: true }> = (
	params,
) => Promise.resolve({ seq: params.seq });

const actualTransport = await import("../transport");
mock.module("../transport", () => ({
	...actualTransport,
	getTransport: () => ({
		request: (_method: string, params: WsParams<"search.text">) => {
			requests.push(params);
			return answer(params);
		},
		subscribe: (channel: string, handler: (data: unknown) => void) => {
			subscriptions.set(channel, handler);
			return () => subscriptions.delete(channel);
		},
	}),
}));

const { requestKeyOf, runTextSearch, wasRequested } = await import("./runner");
const { resetFindInFilesForTests, useFindInFiles } = await import("./state");

const context = { projectId: "p", workspaceId: "w" };
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	requests.length = 0;
	resetFindInFilesForTests();
	answer = (params) => Promise.resolve({ seq: params.seq });
});

test("a search sends search.text with smart case resolved, a clamped query and a growing seq, and applies its batches", async () => {
	const request = { query: "Needle", caseSensitive: false, wholeWord: true, context };
	runTextSearch(request, 1);
	expect(wasRequested(requestKeyOf(request), 1)).toBe(true);
	expect(requests).toHaveLength(1);
	expect(requests[0]).toMatchObject({
		query: "Needle",
		caseSensitive: true,
		wholeWord: true,
		context,
	});
	const first = requests[0]?.seq ?? 0;
	expect(useFindInFiles.getState().searching).toBe(true);

	const push = subscriptions.get(WS_CHANNELS.searchTextResults);
	expect(push).toBeDefined();
	const batch: TextSearchBatch = {
		seq: first,
		root: context,
		files: [
			{
				path: "a.ts",
				matches: [{ line: 3, column: 1, length: 6, text: "Needle", ranges: [[0, 6]] }],
			},
		],
		done: { reason: "complete", files: 1, lines: 1 },
	};
	push?.(batch);
	expect(useFindInFiles.getState().results?.files).toEqual(batch.files);
	expect(useFindInFiles.getState().searching).toBe(false);

	runTextSearch({ ...request, query: "x".repeat(TEXT_SEARCH_LIMITS.maxQuery + 20) }, 1);
	expect(requests[1]?.seq).toBeGreaterThan(first);
	expect(requests[1]?.query).toHaveLength(TEXT_SEARCH_LIMITS.maxQuery);
	expect(requests[1]?.caseSensitive).toBe(false);
	await settle();
});

test("a query under the minimum clears the results without asking the host", () => {
	runTextSearch({ query: "needle", caseSensitive: false, wholeWord: false, context }, 1);
	subscriptions.get(WS_CHANNELS.searchTextResults)?.({
		seq: requests[0]?.seq,
		files: [{ path: "a.ts", matches: [] }],
	});
	expect(useFindInFiles.getState().results).not.toBeNull();

	runTextSearch({ query: "n", caseSensitive: false, wholeWord: false, context }, 1);
	expect(requests).toHaveLength(1);
	expect(useFindInFiles.getState()).toMatchObject({ results: null, searching: false });
});

test("a rejected request fails the search and lets the same request be asked again", async () => {
	answer = () => Promise.reject(new Error("offline"));
	const request = { query: "needle", caseSensitive: false, wholeWord: false, context };
	runTextSearch(request, 1);
	await settle();
	expect(useFindInFiles.getState()).toMatchObject({ searching: false, failed: true });
	expect(wasRequested(requestKeyOf(request), 1)).toBe(false);
});

test("a search that ended failed lets the same request be asked again", () => {
	const request = { query: "needle", caseSensitive: false, wholeWord: false, context };
	runTextSearch(request, 1);
	const seq = requests[0]?.seq ?? 0;
	subscriptions.get(WS_CHANNELS.searchTextResults)?.({
		seq: seq - 1,
		files: [],
		done: { reason: "failed", files: 0, lines: 0 },
	});
	expect(wasRequested(requestKeyOf(request), 1)).toBe(true);
	subscriptions.get(WS_CHANNELS.searchTextResults)?.({
		seq,
		files: [],
		done: { reason: "failed", files: 0, lines: 0 },
	});
	expect(useFindInFiles.getState()).toMatchObject({ searching: false, failed: true });
	expect(wasRequested(requestKeyOf(request), 1)).toBe(false);
});

test("a search still running when the connection changes is asked again there; a finished one is not", () => {
	const request = { query: "needle", caseSensitive: false, wholeWord: false, context };
	runTextSearch(request, 1);
	expect(wasRequested(requestKeyOf(request), 1)).toBe(true);
	expect(wasRequested(requestKeyOf(request), 2)).toBe(false);
	subscriptions.get(WS_CHANNELS.searchTextResults)?.({
		seq: requests[0]?.seq,
		files: [],
		done: { reason: "complete", files: 0, lines: 0 },
	});
	expect(wasRequested(requestKeyOf(request), 2)).toBe(true);
});

test("a cleared query stays idle when the search it replaced sends batches or rejects late; the next search still runs", async () => {
	let reject: (error: Error) => void = () => {};
	answer = () =>
		new Promise((_resolve, fail) => {
			reject = fail;
		});
	const push = (batch: TextSearchBatch) =>
		subscriptions.get(WS_CHANNELS.searchTextResults)?.(batch);
	const request = { query: "needle", caseSensitive: false, wholeWord: false, context };
	const idle = { searching: false, failed: false, results: null, selected: null };
	runTextSearch(request, 1);
	const seq = requests[0]?.seq ?? 0;
	const blank = { ...request, query: "" };
	runTextSearch(blank, 1);
	expect(useFindInFiles.getState()).toMatchObject(idle);

	push({
		seq,
		files: [
			{
				path: "a.ts",
				matches: [{ line: 1, column: 1, length: 6, text: "needle", ranges: [[0, 6]] }],
			},
		],
	});
	expect(useFindInFiles.getState()).toMatchObject(idle);
	push({ seq, files: [], done: { reason: "failed", files: 0, lines: 0 } });
	expect(useFindInFiles.getState()).toMatchObject(idle);
	reject(new Error("offline"));
	await settle();
	expect(useFindInFiles.getState()).toMatchObject(idle);
	expect(wasRequested(requestKeyOf(blank), 1)).toBe(true);

	answer = (params) => Promise.resolve({ seq: params.seq });
	runTextSearch(request, 1);
	const next = requests[1]?.seq ?? 0;
	expect(next).toBeGreaterThan(seq);
	expect(useFindInFiles.getState().searching).toBe(true);
	push({ seq: next, files: [], done: { reason: "complete", files: 0, lines: 0 } });
	expect(useFindInFiles.getState()).toMatchObject({ searching: false, failed: false });
	expect(useFindInFiles.getState().results?.seq).toBe(next);
	await settle();
});
