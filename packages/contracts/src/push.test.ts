import { describe, expect, test } from "bun:test";
import { chatRoute, isAppRoute } from "./push";

describe("chatRoute", () => {
	test("is the host's root with the chat's navigation fragment, each id one encoded segment", () => {
		expect(chatRoute("p1", "w/1", "s 1")).toBe("/#/v1/projects/p1/workspaces/w%2F1/chats/s%201");
	});
});

describe("isAppRoute", () => {
	test("accepts the root and its #/v1 fragments", () => {
		for (const route of ["/", "/#/v1", "/#/v1/projects/p", chatRoute("p", "w", "s")]) {
			expect([route, isAppRoute(route)]).toEqual([route, true]);
		}
	});

	test("refuses anything that could leave the app", () => {
		for (const route of [
			"",
			"https://evil.example/",
			"//evil.example/#/v1",
			"/join#k=x",
			"/#/v2/projects/p",
			"/?owner=x#/v1",
			"/#/v1/projects/p?x",
			"/#/v1/projects/p#q",
			"/#/v1/projects/p q",
			"javascript:alert(1)",
			`/#/v1/${"a".repeat(2048)}`,
			42,
			null,
		]) {
			expect([route, isAppRoute(route)]).toEqual([route, false]);
		}
	});
});
