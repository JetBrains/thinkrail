import { describe, expect, test } from "bun:test";
import { createPanelIntents, PENDING_INTENT_LIMIT } from "./panelIntents";

describe("panel intents", () => {
	test("keep a tab's intents until it follows, in order, then hand it each new one", () => {
		const intents = createPanelIntents();
		const seen: unknown[] = [];
		intents.send("tab", 1);
		intents.send("tab", 2);

		const stop = intents.follow("tab", (intent) => seen.push(intent));
		intents.send("tab", 3);
		stop();
		intents.send("tab", 4);

		expect(seen).toEqual([1, 2, 3]);
		const later: unknown[] = [];
		intents.follow("tab", (intent) => later.push(intent));
		expect(later).toEqual([4]);
	});

	test("never hand one tab's intents to another", () => {
		const intents = createPanelIntents();
		const seen: unknown[] = [];
		intents.follow("a", (intent) => seen.push(intent));

		intents.send("b", "for b");

		expect(seen).toEqual([]);
	});

	test("keep only the newest pending intents of a tab that has not followed yet", () => {
		const intents = createPanelIntents();
		for (let index = 0; index < PENDING_INTENT_LIMIT + 3; index += 1) intents.send("tab", index);
		const seen: unknown[] = [];

		intents.follow("tab", (intent) => seen.push(intent));

		expect(seen).toHaveLength(PENDING_INTENT_LIMIT);
		expect(seen[0]).toBe(3);
	});
});
