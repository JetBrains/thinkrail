import { expect, test } from "bun:test";
import { parseCollapsedSections } from "./panelSectionCollapse";

test("the persisted section list round-trips and drops malformed parts", () => {
	expect(parseCollapsedSections(JSON.stringify(["chats", "projects"]))).toEqual([
		"chats",
		"projects",
	]);
	expect(parseCollapsedSections(JSON.stringify(["chats"]))).toEqual(["chats"]);
	expect(parseCollapsedSections(null)).toEqual([]);
	expect(parseCollapsedSections("{not json")).toEqual([]);
	expect(parseCollapsedSections(JSON.stringify({ chats: true }))).toEqual([]);
	expect(parseCollapsedSections(JSON.stringify(["chats", 3, "bogus", null]))).toEqual(["chats"]);
});