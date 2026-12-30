import { describe, expect, test } from "bun:test";
import type { ExtensionQueryParams, Project, Workspace } from "@thinkrail/contracts";
import type { PanelDeclaration } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import type { RegisteredPanel } from "../extensions";
import {
	actionBadge,
	type BadgeSchedule,
	badgeProjectOf,
	createExtensionBadges,
	parseBadgeValue,
	selectRailBadgeProject,
} from "./extensionBadges";

const t = currentTranslator();
const declaration = (overrides: Partial<PanelDeclaration> = {}): PanelDeclaration => ({
	title: "sessionInsights.panel.title",
	icon: () => null,
	scopes: ["project"],
	load: async () => ({ default: () => null }),
	badge: { query: "findings.count", label: "sessionInsights.panel.badge" },
	...overrides,
});
const hub: RegisteredPanel = { extension: "insights", panel: "hub", declaration: declaration() };
const other: RegisteredPanel = { extension: "other", panel: "list", declaration: declaration() };
const { badge: _, ...unbadged } = declaration();
const plain: RegisteredPanel = { extension: "insights", panel: "plain", declaration: unbadged };

interface Ask {
	readonly params: ExtensionQueryParams;
	resolve(value: unknown): void;
	reject(error: unknown): void;
}

function harness() {
	const asks: Ask[] = [];
	const world = {
		generation: 1 as number | null,
		visible: true,
		openable: [hub, other, plain] as readonly RegisteredPanel[],
		scheduled: 0,
		stopped: 0,
		handlers: null as BadgeSchedule | null,
	};
	const badges = createExtensionBadges({
		request: (params) => new Promise((resolve, reject) => asks.push({ params, resolve, reject })),
		generation: () => world.generation,
		openable: () => world.openable,
		visible: () => world.visible,
		schedule: (handlers) => {
			world.scheduled += 1;
			world.handlers = handlers;
			return () => {
				world.stopped += 1;
			};
		},
	});
	const answer = async (index: number, value: unknown) => {
		asks[index]?.resolve(value);
		await Promise.resolve();
		await Promise.resolve();
	};
	return { asks, world, badges, answer };
}

const target = (projectId: string, panel = hub) => ({ panel, projectId });

describe("a badge's answer", () => {
	test("is a non-negative whole count; extra fields such as a tone are ignored, anything else is none", () => {
		expect(parseBadgeValue({ count: 3, tone: "warning", tally: {}, remembered: true })).toEqual({
			count: 3,
		});
		expect(parseBadgeValue({ count: 0 })).toEqual({ count: 0 });
		for (const malformed of [
			null,
			"3",
			{ count: "3" },
			{ count: -1 },
			{ count: 1.5 },
			{ count: Number.POSITIVE_INFINITY },
			{ tone: "error" },
		])
			expect(parseBadgeValue(malformed)).toBeNull();
	});

	test("shows only above zero, said with the panel's plural label", () => {
		expect(actionBadge(t, hub, { count: 3 })).toEqual({
			count: 3,
			label: "3 findings to look at",
		});
		expect(actionBadge(t, hub, { count: 1 })?.label).toBe("1 finding to look at");
		expect(actionBadge(t, hub, { count: 0 })).toBeUndefined();
		expect(actionBadge(t, hub, null)).toBeUndefined();
		expect(actionBadge(t, plain, { count: 3 })).toBeUndefined();
	});
});

describe("whose project a badge counts", () => {
	const workspace = (id: string, projectId: string, kind?: Workspace["kind"]): Workspace => ({
		id,
		projectId,
		name: id,
		branch: "main",
		baseBranch: "main",
		worktreePath: `/tmp/${id}`,
		...(kind ? { kind } : {}),
	});
	const project = (id: string, kind?: Project["kind"]): Project => ({
		id,
		name: id,
		path: `/tmp/${id}`,
		slug: id,
		lastOpened: 0,
		...(kind ? { kind } : {}),
	});
	const projects = [project("chats", "chats"), project("p1"), project("p2")];
	const workspaces = { p1: [workspace("w1", "p1")], chats: [workspace("c1", "chats", "chat")] };

	test("a chat's: its workspace's project, none for a chat without a project", () => {
		expect(badgeProjectOf(workspace("w1", "p1"))).toBe("p1");
		expect(badgeProjectOf(workspace("c1", "chats", "chat"))).toBeNull();
		expect(badgeProjectOf(null)).toBeNull();
	});

	test("the rail's: the active workspace's, else on Project Home the context repository's", () => {
		const state = { workspaces, projects, selectedProjectId: "p2" };
		expect(selectRailBadgeProject({ ...state, activeWorkspaceId: "w1" })).toBe("p1");
		expect(selectRailBadgeProject({ ...state, activeWorkspaceId: "c1" })).toBeNull();
		expect(selectRailBadgeProject({ ...state, activeWorkspaceId: "gone" })).toBeNull();
		expect(selectRailBadgeProject({ ...state, activeWorkspaceId: null })).toBe("p2");
		expect(
			selectRailBadgeProject({ ...state, activeWorkspaceId: null, selectedProjectId: "chats" }),
		).toBe("p1");
	});
});

describe("the badge store", () => {
	test("asks once per extension, panel and project however many surfaces show it, with the project", async () => {
		const { asks, badges, answer } = harness();
		const rail = () => {};
		const header = () => {};
		const stopRail = badges.subscribe([target("p1")], rail);
		const stopHeader = badges.subscribe([target("p1"), target("p1")], header);
		expect(asks.map(({ params }) => params)).toEqual([
			{ extension: "insights", method: "findings.count", params: { projectId: "p1" } },
		]);
		badges.subscribe([target("p2"), target("p1", other)], () => {});
		expect(asks.map(({ params }) => [params.extension, params.params])).toEqual([
			["insights", { projectId: "p1" }],
			["insights", { projectId: "p2" }],
			["other", { projectId: "p1" }],
		]);
		await answer(0, { count: 4 });
		const [shown] = badges.snapshot([target("p1")]);
		expect(shown).toEqual({ count: 4 });
		expect(badges.snapshot([target("p1")])[0]).toBe(shown);
		stopRail();
		stopHeader();
	});

	test("tells only the surfaces of the badge that changed, and keeps an unchanged answer as it was", async () => {
		const { badges, world, answer } = harness();
		let one = 0;
		let two = 0;
		badges.subscribe([target("p1")], () => {
			one += 1;
		});
		badges.subscribe([target("p2")], () => {
			two += 1;
		});
		await answer(0, { count: 2 });
		expect([one, two]).toEqual([1, 0]);
		const before = badges.snapshot([target("p1"), target("p2")]);
		world.handlers?.ask();
		await answer(2, { count: 2, at: 5 });
		expect([one, two]).toEqual([1, 0]);
		expect(badges.snapshot([target("p1"), target("p2")])).toBe(before);
	});

	test("runs its schedule while anyone shows a badge, and asks anew for the first surface after none", async () => {
		const { asks, badges, world } = harness();
		const first = badges.subscribe([target("p1")], () => {});
		const second = badges.subscribe([target("p1")], () => {});
		expect([world.scheduled, world.stopped]).toEqual([1, 0]);
		first();
		expect(world.stopped).toBe(0);
		second();
		expect(world.stopped).toBe(1);
		asks[0]?.resolve({ count: 1 });
		await Promise.resolve();
		badges.subscribe([target("p1")], () => {});
		expect(asks).toHaveLength(2);
		expect(world.scheduled).toBe(2);
	});

	test("on focus or the interval asks every badge shown, unless its answer is still on the way", async () => {
		const { asks, badges, world, answer } = harness();
		const stop = badges.subscribe([target("p1")], () => {});
		badges.subscribe([target("p2")], () => {})();
		world.handlers?.ask();
		expect(asks).toHaveLength(2);
		await answer(0, { count: 1 });
		world.handlers?.ask();
		expect(asks.map(({ params }) => params.params)).toEqual([
			{ projectId: "p1" },
			{ projectId: "p2" },
			{ projectId: "p1" },
		]);
		stop();
	});

	test("a refresh asks its extension's shown badges at once, and a superseded answer is dropped", async () => {
		const { asks, badges, answer } = harness();
		badges.subscribe([target("p1"), target("p1", other)], () => {});
		badges.refresh("insights");
		expect(asks.map(({ params }) => params.extension)).toEqual(["insights", "other", "insights"]);
		await answer(2, { count: 1 });
		await answer(0, { count: 9 });
		expect(badges.snapshot([target("p1")])).toEqual([{ count: 1 }]);
	});

	test("asks nothing while the page is hidden, the host is not connected or the panel is not openable", async () => {
		const { asks, badges, world } = harness();
		world.visible = false;
		badges.subscribe([target("p1")], () => {});
		world.handlers?.ask();
		badges.refresh("insights");
		world.visible = true;
		world.generation = null;
		world.handlers?.ask();
		world.generation = 1;
		world.openable = [other];
		world.handlers?.ask();
		badges.subscribe([target("p1", plain)], () => {});
		expect(asks).toHaveLength(0);
		world.openable = [hub];
		world.handlers?.ask();
		expect(asks).toHaveLength(1);
	});

	test("a refused or malformed answer shows none, and the next ask tries again", async () => {
		const { asks, badges, world, answer } = harness();
		badges.subscribe([target("p1")], () => {});
		await answer(0, { count: 3 });
		world.handlers?.ask();
		await answer(1, { count: "3" });
		expect(badges.snapshot([target("p1")])).toEqual([null]);
		world.handlers?.ask();
		asks[2]?.reject(new Error("UNKNOWN_EXTENSION_QUERY"));
		await Promise.resolve();
		await Promise.resolve();
		expect(badges.snapshot([target("p1")])).toEqual([null]);
		world.handlers?.ask();
		await answer(3, { count: 2 });
		expect(badges.snapshot([target("p1")])).toEqual([{ count: 2 }]);
	});

	test("a new connection drops what the last one answered and ignores its late answers", async () => {
		const { asks, badges, world, answer } = harness();
		let told = 0;
		badges.subscribe([target("p1")], () => {
			told += 1;
		});
		await answer(0, { count: 3 });
		world.handlers?.ask();
		world.generation = 2;
		world.handlers?.reconnect();
		expect(told).toBe(2);
		expect(badges.snapshot([target("p1")])).toEqual([null]);
		expect(asks).toHaveLength(3);
		await answer(1, { count: 7 });
		expect(badges.snapshot([target("p1")])).toEqual([null]);
		await answer(2, { count: 1 });
		expect(badges.snapshot([target("p1")])).toEqual([{ count: 1 }]);
	});
});

test("a replacement under the same panel id gets a fresh query and ignores the old reply", async () => {
	const { world, asks, badges, answer } = harness();
	const old = badges.subscribe([target("p1")], () => {});
	old();
	const next = {
		...hub,
		declaration: declaration({
			badge: { query: "new.count", label: "sessionInsights.panel.badge" },
		}),
	};
	world.openable = [next];
	const targets = [target("p1", next)];
	const stop = badges.subscribe(targets, () => {});
	expect(asks[1]?.params.method).toBe("new.count");
	await answer(1, { count: 3 });
	await answer(0, { count: 99 });
	expect(badges.snapshot(targets)).toEqual([{ count: 3 }]);
	stop();
});
