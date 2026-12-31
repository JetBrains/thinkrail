import { afterAll, expect, spyOn, test } from "bun:test";
import { HISTORY_AS_OF_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { getHistoryIndex } from "../history";
import { handleRequest } from "./handlers";

const search = spyOn(getHistoryIndex(), "search");
afterAll(() => search.mockRestore());

test("only a client older than the asOf retry gets answers that settle without it", async () => {
	search.mockResolvedValue({
		prompts: [],
		messages: [],
		promptTotal: 0,
		messageTotal: 0,
		indexing: false,
	});
	const ask = (protocolVersion: number) =>
		handleRequest(
			"history.search",
			{ query: "x", scope: { kind: "all" }, asOf: 3 },
			{ clientKey: "history-search", protocolVersion },
		);
	await ask(HISTORY_AS_OF_PROTOCOL_VERSION - 1);
	await ask(HISTORY_AS_OF_PROTOCOL_VERSION);
	expect(search.mock.calls.map(([input]) => [input.settles, input.asOf])).toEqual([
		[true, 3],
		[false, 3],
	]);
});
