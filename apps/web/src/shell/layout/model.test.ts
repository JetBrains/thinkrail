import { describe, expect, test } from "bun:test";
import { applyLocale, currentTranslator } from "@thinkrail/locales/react";
import type { LayoutAttention } from "../../lib";
import {
	adoptToolSelections,
	canShowSide,
	changedToolSelections,
	closeLayoutTab,
	closePlacedResource,
	collectAllGroups,
	collectCenterGroups,
	createAuxiliaryGroup,
	createSideGroup,
	describeLayoutGroup,
	findTabLocation,
	hideAuxiliaryPanels,
	hideBottom,
	hideSide,
	isLayoutUnavailable,
	keptPanelsToRestore,
	type LayoutOperationResult,
	layoutTabName,
	moveTabToGroup,
	openCenterTab,
	reconcileAttention,
	removeLayoutGroup,
	removeSessionLayoutTabs,
	resizeAuxiliaryGroups,
	resizeBottomRegion,
	resizeSideGroups,
	resizeSideRegion,
	revealPlacedTab,
	revealTool,
	selectTab,
	separatePanesReason,
	setAuxiliaryGroupFolded,
	setBottomAlignment,
	setSideGroupFolded,
	setSideVisibility,
	showBottom,
	shownAuxiliaryRegions,
	showSide,
	splitCenterGroup,
	toggleAuxiliaryPanels,
	toolTab,
	unplacedTools,
	unplacedToolsForRegion,
	validateLayoutDocument,
	withAvailablePlacementId,
} from "./model";
import { BUILTIN_LAYOUT_PRESETS } from "./presets";
import type {
	LayoutCenterTab,
	LayoutExtensionTab,
	LayoutFileTab,
	LayoutResourceTab,
	LayoutTerminalTab,
	WorkspaceLayoutDocument,
} from "./types";

const file = (id: string): LayoutFileTab => ({
	kind: "file",
	id,
	name: `${id}.ts`,
	path: `${id}.ts`,
});

const resource = (id: string, resourceId = id): LayoutResourceTab => ({
	kind: "resource",
	id,
	name: id,
	sessionId: "session",
	resource: "subagent",
	resourceId,
});

function baseDocument(tabs: LayoutCenterTab[] = []): WorkspaceLayoutDocument {
	return {
		version: 2,
		center: { kind: "group", id: "center-a", tabs },
		left: {
			visible: true,
			width: 0.18,
			groups: [{ id: "left-a", weight: 1, folded: false, tabs: [toolTab("projects")] }],
		},
		right: {
			visible: true,
			width: 0.28,
			groups: [{ id: "right-a", weight: 1, folded: false, tabs: [toolTab("files")] }],
		},
		bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
		toolRestoreTargets: {},
	};
}

function mutation(result: LayoutOperationResult) {
	if (isLayoutUnavailable(result)) throw new Error(result.reason);
	return result;
}

describe("workspace layout model", () => {
	test("revealing a tool never joins a terminal pane: beside its restore target, or the first pane that can take it", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "terminal:right",
			tabKey: "right",
			name: "Shell",
		};
		let document = baseDocument();
		document = mutation(closeLayoutTab(document, "tool:files")).document;
		expect(document.toolRestoreTargets.files).toMatchObject({
			region: "right",
			groupId: "right-a",
		});
		document = mutation(
			moveTabToGroup(document, terminal, { area: "right", groupId: "right-a" }),
		).document;
		const beside = mutation(revealTool(document, "files", 6)).document;
		expect(beside.right.groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([
			["terminal:right"],
			["tool:files"],
		]);
		expect(revealTool(document, "files", 1)).toEqual({
			reason: "There is no auxiliary group available for this tool.",
		});
		const twoPanes = mutation(createAuxiliaryGroup(document, "right", toolTab("plan"), 1, 6));
		const atLimit = mutation(revealTool(twoPanes.document, "files", 2)).document;
		expect(atLimit.right.groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([
			["terminal:right"],
			["tool:plan", "tool:files"],
		]);
	});

	test("a pane is described by its tab names, capped, never by an id", () => {
		const terminal = (n: number): LayoutTerminalTab => ({
			kind: "terminal",
			id: `terminal:${n}`,
			tabKey: `t${n}`,
			name: `Terminal ${n}`,
		});
		expect(describeLayoutGroup(currentTranslator(), [])).toBe("(empty)");
		expect(describeLayoutGroup(currentTranslator(), [toolTab("plan"), toolTab("review")])).toBe(
			"(TODO List, Review)",
		);
		expect(
			describeLayoutGroup(currentTranslator(), [
				terminal(1),
				terminal(2),
				terminal(3),
				terminal(4),
				terminal(5),
			]),
		).toBe("(Terminal 1, Terminal 2, Terminal 3, +2)");
	});

	test("show restores an all-folded side or bottom on the first request", () => {
		const document = baseDocument();
		const group = document.right.groups[0];
		if (!group) throw new Error("Missing group fixture");
		group.folded = true;
		document.bottom = {
			...document.bottom,
			visible: true,
			groups: [{ id: "bottom-folded", weight: 1, folded: true, tabs: [] }],
		};
		const attention = reconcileAttention(document, undefined);
		expect(
			mutation(showSide(document, "right", 6, attention)).document.right.groups[0]?.folded,
		).toBe(false);
		expect(mutation(showBottom(document, 6, 3, attention)).document.bottom.groups[0]?.folded).toBe(
			false,
		);
	});

	test("canonical tool labels override stale persisted display copy", () => {
		const legacyFiles = { ...toolTab("files"), name: "All files" };
		expect(toolTab("files").name).toBe("Files");
		expect(layoutTabName(currentTranslator(), legacyFiles)).toBe("Files");
		expect(layoutTabName(currentTranslator(), file("one"))).toBe("one.ts");
	});

	test("default chat, terminal, Changes, diff and plan names follow the current language", async () => {
		await applyLocale("de", {
			de: {
				"store.chatTab.defaultName": "Unterhaltung",
				"store.terminal.defaultTitle": "Konsole {{index}}",
				"changes.tab.name": "Änderungen",
				"chat.todo.planDocName": "Plan: {{title}}",
			},
		});
		try {
			const t = currentTranslator();
			const chat = (name: string) => ({ kind: "chat", id: "c", name, sessionId: "s" }) as const;
			expect(layoutTabName(t, chat(""))).toBe("Unterhaltung");
			expect(layoutTabName(t, chat("Fix login"))).toBe("Fix login");
			const prompts = { s: "Please refactor the authentication module so that tokens refresh" };
			expect(layoutTabName(t, chat(""), prompts)).toBe(
				"Please refactor the authentication module so\u2026",
			);
			expect(layoutTabName(t, chat("Fix login"), prompts)).toBe("Fix login");
			expect(layoutTabName(t, chat(""), { other: "x" })).toBe("Unterhaltung");
			expect(describeLayoutGroup(t, [chat(""), toolTab("plan")], prompts)).toContain(
				"Please refactor the authentication module so\u2026",
			);
			const plan = {
				kind: "document",
				id: "d",
				name: "",
				documentKind: "todo-plan",
				sourceId: "s",
				docPath: "TODO.md",
			} as const;
			expect(layoutTabName(t, plan)).toBe("Plan: Unterhaltung");
			expect(layoutTabName(t, plan, prompts)).toBe(
				"Plan: Please refactor the authentication module so\u2026",
			);
			expect(layoutTabName(t, { kind: "terminal", id: "t", name: "Terminal 2", tabKey: "k" })).toBe(
				"Konsole 2",
			);
			expect(
				layoutTabName(t, { kind: "changes", id: "x", name: "", scope: { kind: "branch" } }),
			).toBe("Änderungen");
			expect(
				layoutTabName(t, {
					kind: "diff",
					id: "d",
					name: "a.ts",
					path: "src/a.ts",
					scope: { kind: "branch" },
				}),
			).toBe("a.ts");
			expect(
				layoutTabName(t, {
					kind: "document",
					id: "p",
					name: "",
					documentKind: "todo-plan",
					sourceId: "s",
					docPath: "TODO.md",
				}),
			).toBe("Plan: Unterhaltung");
		} finally {
			await applyLocale("en", {});
		}
	});

	test("an extension tab is center-only, never a preview, and opens once per extension, panel and params", () => {
		const panel = (id: string, params: Record<string, string>): LayoutExtensionTab => ({
			kind: "extension",
			id,
			name: "",
			extension: "insights",
			panel: "sessions",
			titleKey: "common.retry",
			params,
		});
		let document = mutation(
			openCenterTab(baseDocument(), panel("first", { a: "1", b: "2" }), "center-a", "preview"),
		).document;
		document = mutation(
			openCenterTab(document, panel("second", { b: "2", a: "1" }), "center-a", "preview"),
		).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["first"]);
		expect(document.center.previewTabId).toBeUndefined();
		document = mutation(openCenterTab(document, panel("third", {}), "center-a", "keep")).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["first", "third"]);
		expect(validateLayoutDocument(document, 6)).toEqual([]);
		expect(
			isLayoutUnavailable(
				moveTabToGroup(document, panel("first", { a: "1", b: "2" }), {
					area: "right",
					groupId: "right-a",
				}),
			),
		).toBe(true);
	});

	test("an extension tab is named by its stored name, else its title key while this build has it, else its panel id", async () => {
		const tab = (name: string, titleKey: string): LayoutExtensionTab => ({
			kind: "extension",
			id: "x",
			name,
			extension: "insights",
			panel: "sessions",
			titleKey,
			params: {},
		});
		await applyLocale("de", { de: { "common.retry": "Erneut versuchen" } });
		try {
			const t = currentTranslator();
			expect(layoutTabName(t, tab("", "common.retry"))).toBe("Erneut versuchen");
			expect(layoutTabName(t, tab("", "a.key.this.build.lacks"))).toBe("sessions");
			expect(layoutTabName(t, tab("Pinned", "common.retry"))).toBe("Pinned");
		} finally {
			await applyLocale("en", {});
		}
	});

	test("a kept tab opened after another sits right after it; an unknown anchor appends", () => {
		let document = baseDocument();
		for (const id of ["one", "two", "three"])
			document = mutation(openCenterTab(document, file(id), "center-a", "keep")).document;
		document = mutation(
			openCenterTab(document, file("peer"), "center-a", "keep", false, "one"),
		).document;
		if (document.center.kind !== "group") return;
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["one", "peer", "two", "three"]);
		document = mutation(
			openCenterTab(document, file("late"), "center-a", "keep", false, "missing"),
		).document;
		if (document.center.kind !== "group") return;
		expect(document.center.tabs.map((tab) => tab.id).at(-1)).toBe("late");
	});

	test("opens one canonical tab and keeps preview promotion one-way", () => {
		let document = baseDocument();
		document = mutation(openCenterTab(document, file("one"), "center-a", "preview")).document;
		expect(document.center.kind).toBe("group");
		if (document.center.kind !== "group") return;
		expect(document.center.previewTabId).toBe("one");
		document = mutation(openCenterTab(document, file("two"), "center-a", "preview")).document;
		if (document.center.kind !== "group") return;
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["two"]);
		document = mutation(openCenterTab(document, file("two"), "center-a", "keep")).document;
		if (document.center.kind !== "group") return;
		expect(document.center.previewTabId).toBeUndefined();
		const reopened = mutation(openCenterTab(document, file("two"), "center-a", "preview"));
		expect(reopened.document).toBe(document);
		expect(reopened.focusTabId).toBe("two");
		const canonicalAlias = { ...file("alias"), path: "two.ts" };
		const deduplicated = mutation(openCenterTab(document, canonicalAlias, "center-a", "keep"));
		expect(deduplicated.document).toBe(document);
		expect(deduplicated.focusTabId).toBe("two");
		const identityMutation = openCenterTab(
			document,
			{ ...file("two"), path: "other.ts", name: "Not the same resource" },
			"center-a",
			"keep",
		);
		expect(identityMutation).toEqual({ reason: "That tab id belongs to another resource." });

		const chat: LayoutCenterTab = {
			kind: "chat",
			id: "chat:one",
			name: "Chat",
			sessionId: "one",
		};
		document = mutation(openCenterTab(document, chat, "center-a", "preview")).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.previewTabId).toBeUndefined();
		expect(openCenterTab(document, { ...chat, id: "two" }, "center-a", "keep")).toEqual({
			reason: "That tab id belongs to another resource.",
		});
		const renamed = mutation(
			openCenterTab(document, { ...chat, name: "Plan the migration" }, "center-a", "keep"),
		);
		const placed = collectCenterGroups(renamed.document.center).flatMap((group) => group.tabs);
		expect(placed).toContainEqual({ ...chat, name: "Plan the migration" });
		expect(placed).toHaveLength(2);
	});

	test("a resource tab previews, gives way to the next preview, stays once kept, and is center-only", () => {
		const chat: LayoutCenterTab = { kind: "chat", id: "chat", name: "Chat", sessionId: "session" };
		let document = mutation(
			openCenterTab(baseDocument([chat]), resource("scout"), "center-a", "preview"),
		).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.previewTabId).toBe("scout");
		document = mutation(openCenterTab(document, resource("log"), "center-a", "preview")).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["chat", "log"]);
		expect(document.center.previewTabId).toBe("log");
		const same = mutation(openCenterTab(document, resource("alias", "log"), "center-a", "preview"));
		expect(same.document).toBe(document);
		expect(same.focusTabId).toBe("log");
		document = mutation(openCenterTab(document, resource("log"), "center-a", "keep")).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.previewTabId).toBeUndefined();
		document = mutation(openCenterTab(document, file("next"), "center-a", "preview")).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["chat", "log", "next"]);
		expect(validateLayoutDocument(document, 6)).toEqual([]);
		expect(
			isLayoutUnavailable(
				moveTabToGroup(document, resource("log"), { area: "right", groupId: "right-a" }),
			),
		).toBe(true);
	});

	test("a coalesced preview-to-keep open claims the preview slot in one final mutation", () => {
		let document = mutation(
			openCenterTab(baseDocument(), file("previewed"), "center-a", "preview"),
		).document;
		document = mutation(openCenterTab(document, file("kept"), "center-a", "keep", true)).document;
		if (document.center.kind !== "group") throw new Error("expected one center group");
		expect(document.center.tabs.map((tab) => tab.id)).toEqual(["kept"]);
		expect(document.center.previewTabId).toBeUndefined();
	});

	test("builds recursive splits, enforces four leaves, and promotes the surviving sibling", () => {
		let document = baseDocument([file("one"), file("two"), file("three"), file("four")]);
		expect(
			isLayoutUnavailable(splitCenterGroup(document, "center-a", "right", file("missing"))),
		).toBe(true);
		expect(
			isLayoutUnavailable(
				splitCenterGroup(document, "center-a", "right", { ...file("one"), path: "not-one.ts" }),
			),
		).toBe(true);
		for (const direction of ["right", "down", "left"] as const) {
			const group = collectCenterGroups(document.center).find(
				(candidate) => candidate.tabs.length > 1,
			);
			const tab = group?.tabs.at(-1);
			if (!group || !tab) throw new Error("missing splittable center group");
			document = mutation(splitCenterGroup(document, group.id, direction, tab)).document;
		}
		expect(collectCenterGroups(document.center)).toHaveLength(4);
		const blockedGroup = collectCenterGroups(document.center)[0];
		const blockedTab = blockedGroup?.tabs[0];
		if (!blockedGroup || !blockedTab) throw new Error("missing blocked split fixture");
		const blocked = splitCenterGroup(document, blockedGroup.id, "up", blockedTab);
		expect(isLayoutUnavailable(blocked)).toBe(true);

		const source = collectCenterGroups(document.center).find((group) => group.tabs.length > 0);
		if (!source) throw new Error("missing populated center group");
		for (const tab of [...source.tabs]) document = closeLayoutTab(document, tab.id).document;
		expect(collectCenterGroups(document.center)).toHaveLength(4);
		document = mutation(
			removeLayoutGroup(currentTranslator(), document, { area: "center", groupId: source.id }),
		).document;
		expect(collectCenterGroups(document.center)).toHaveLength(3);

		let singleton = baseDocument([file("alpha"), file("beta")]);
		singleton = mutation(splitCenterGroup(singleton, "center-a", "right", file("beta"))).document;
		const alphaGroup = collectCenterGroups(singleton.center).find((group) =>
			group.tabs.some((tab) => tab.id === "alpha"),
		);
		if (!alphaGroup) throw new Error("missing singleton split source");
		singleton = mutation(
			splitCenterGroup(singleton, alphaGroup.id, "down", file("alpha")),
		).document;
		expect(
			collectCenterGroups(singleton.center).filter((group) => group.tabs.length === 0),
		).toHaveLength(1);
	});

	test("moves terminals across domains but rejects side placement for files", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "legacy-stable-terminal-placement",
			name: "Terminal 1",
			tabKey: "t1",
		};
		let document = baseDocument([file("one"), terminal]);
		const intoToolPane = moveTabToGroup(document, terminal, { area: "right", groupId: "right-a" });
		expect(intoToolPane).toEqual({ reason: separatePanesReason(currentTranslator()) });
		document = mutation(createAuxiliaryGroup(document, "right", terminal, 1, 6)).document;
		const terminalPane = document.right.groups[1];
		if (!terminalPane) throw new Error("Missing terminal pane fixture");
		expect(findTabLocation(document, terminal.id)).toEqual({
			area: "right",
			groupId: terminalPane.id,
		});
		expect(
			moveTabToGroup(document, toolTab("files"), { area: "right", groupId: terminalPane.id }),
		).toEqual({ reason: separatePanesReason(currentTranslator()) });
		const renamedTerminal = { ...terminal, name: "Build shell" };
		document = mutation(openCenterTab(document, renamedTerminal, "center-a", "preview")).document;
		expect(
			collectAllGroups(document)
				.flatMap((group) => group.tabs)
				.find((tab) => tab.id === terminal.id)?.name,
		).toBe("Build shell");
		expect(findTabLocation(document, terminal.id)).toEqual({
			area: "right",
			groupId: terminalPane.id,
		});
		const illegal = moveTabToGroup(document, file("one"), { area: "right", groupId: "right-a" });
		expect(isLayoutUnavailable(illegal)).toBe(true);
		document = mutation(
			moveTabToGroup(
				document,
				{ ...renamedTerminal, id: "terminal:canonical-alias" },
				{ area: "center", groupId: "center-a" },
			),
		).document;
		expect(findTabLocation(document, terminal.id)?.area).toBe("center");
		expect(findTabLocation(document, "terminal:canonical-alias")).toBeNull();
	});

	test("bottom groups accept auxiliary tabs, preserve empty slots, and use independent geometry", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "terminal:bottom",
			name: "Bottom terminal",
			tabKey: "bottom",
		};
		let document = baseDocument([file("one"), terminal]);
		document = mutation(createAuxiliaryGroup(document, "bottom", terminal, 0, 1)).document;
		const [bottomGroup] = document.bottom.groups;
		if (!bottomGroup) throw new Error("expected one bottom group");
		expect(findTabLocation(document, terminal.id)).toEqual({
			area: "bottom",
			groupId: bottomGroup.id,
		});
		expect(document.bottom.visible).toBe(true);
		expect(
			isLayoutUnavailable(createAuxiliaryGroup(document, "bottom", toolTab("plan"), 1, 1)),
		).toBe(true);
		document = mutation(createAuxiliaryGroup(document, "bottom", toolTab("plan"), 1, 2)).document;
		expect(document.bottom.groups).toHaveLength(2);
		expect(
			isLayoutUnavailable(
				moveTabToGroup(document, file("one"), {
					area: "bottom",
					groupId: document.bottom.groups[0]?.id ?? "missing",
				}),
			),
		).toBe(true);
		const firstGroupId = document.bottom.groups[0]?.id;
		if (!firstGroupId) throw new Error("missing first bottom group");
		document = mutation(setAuxiliaryGroupFolded(document, "bottom", firstGroupId, true)).document;
		document = resizeAuxiliaryGroups(document, "bottom", [5, 95]);
		expect(document.bottom.groups.map((group) => group.weight)).toEqual([0.5, 0.5]);
		document = setBottomAlignment(document, "full");
		document = resizeBottomRegion(document, 0.9);
		expect(document.bottom.alignment).toBe("full");
		expect(document.bottom.height).toBe(0.7);
		document = closeLayoutTab(document, terminal.id).document;
		expect(document.bottom.groups).toHaveLength(2);
		expect(document.bottom.groups[0]?.tabs).toEqual([]);
		expect(document.bottom.groups[1]?.tabs).toEqual([toolTab("plan")]);
		expect(document.bottom.visible).toBe(true);
		document = closeLayoutTab(document, "tool:plan").document;
		expect(document.bottom.groups.map((group) => group.tabs)).toEqual([[], []]);
		expect(document.bottom.visible).toBe(true);
		expect(document.toolRestoreTargets.plan?.region).toBe("bottom");
		const revealed = mutation(revealTool(document, "plan", 6, 2));
		expect(findTabLocation(revealed.document, revealed.focusTabId ?? "missing")?.area).toBe(
			"bottom",
		);
		expect(revealed.document.bottom.visible).toBe(true);
		expect(validateLayoutDocument(revealed.document, 6, 2)).toEqual([]);
	});

	test("revealing a placed tab shows its hidden side, unfolds its group and focuses it", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "terminal:left",
			tabKey: "left",
			name: "Shell",
		};
		const base = baseDocument([file("a")]);
		const document: WorkspaceLayoutDocument = {
			...base,
			left: {
				...base.left,
				visible: false,
				groups: [
					...base.left.groups.map((group) => ({ ...group, weight: 0.5 })),
					{ id: "left-terminal", weight: 0.5, folded: true, tabs: [terminal] },
				],
			},
		};
		expect(validateLayoutDocument(document, 6, 3)).toEqual([]);
		const revealed = revealPlacedTab(document, terminal.id);
		expect(revealed?.document.left.visible).toBe(true);
		expect(revealed?.document.left.groups.map((group) => group.folded)).toEqual([false, false]);
		expect(revealed?.focusGroupId).toBe("left-terminal");
		expect(revealed?.focusTabId).toBe(terminal.id);

		const shown = revealPlacedTab(revealed?.document ?? document, terminal.id);
		expect(shown?.document).toBe(revealed?.document);
		expect(revealPlacedTab(document, "missing")).toBeNull();
		const center = revealPlacedTab(baseDocument([file("a")]), "a");
		expect(center).toMatchObject({ focusGroupId: "center-a", focusTabId: "a" });
	});

	test("bottom removal preserves every frame group after its final tab closes", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "terminal:bottom",
			name: "Bottom terminal",
			tabKey: "bottom",
		};
		const document = baseDocument([file("one")]);
		document.bottom = {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [
				{ id: "deliberate-empty", weight: 0.25, folded: false, tabs: [] },
				{ id: "vacated", weight: 0.75, folded: false, tabs: [terminal] },
			],
		};

		const closed = closeLayoutTab(document, terminal.id).document;

		expect(closed.bottom.groups).toEqual([
			{ id: "deliberate-empty", weight: 0.25, folded: false, tabs: [] },
			{ id: "vacated", weight: 0.75, folded: false, tabs: [] },
		]);
		expect(closed.bottom.visible).toBe(true);
	});

	test("moving a bottom group's final tab preserves its source frame group", () => {
		const terminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "terminal:bottom",
			name: "Bottom terminal",
			tabKey: "bottom",
		};
		const document = baseDocument([file("one")]);
		document.bottom = {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [
				{ id: "source", weight: 0.4, folded: false, tabs: [terminal] },
				{ id: "destination", weight: 0.6, folded: false, tabs: [] },
			],
		};

		const moved = mutation(
			moveTabToGroup(document, terminal, { area: "bottom", groupId: "destination" }),
		).document;

		expect(moved.bottom.groups).toEqual([
			{ id: "source", weight: 0.4, folded: false, tabs: [] },
			{ id: "destination", weight: 0.6, folded: false, tabs: [terminal] },
		]);
	});

	test("bottom hide and show preserve focus, restore tools, and seed a process-free slot", () => {
		const empty = baseDocument([file("one")]);
		const shown = mutation(showBottom(empty, 6, 3));
		expect(shown.document.bottom.visible).toBe(true);
		expect(shown.document.bottom.groups).toHaveLength(1);
		expect(shown.document.bottom.groups[0]?.tabs).toEqual([]);
		const attention = reconcileAttention(shown.document, undefined);
		const hidden = hideBottom(shown.document, attention);
		expect(hidden.document.bottom.visible).toBe(false);
		expect(hidden.focusGroupId).toBe("center-a");
		expect(hidden.focusOnlyIfLost).toBe(true);

		const restorable = baseDocument();
		restorable.toolRestoreTargets.plan = { region: "bottom", index: 0 };
		const restored = mutation(showBottom(restorable, 6, 3));
		expect(findTabLocation(restored.document, "tool:plan")?.area).toBe("bottom");
		expect(restored.document.bottom.visible).toBe(true);
	});

	test("rejects no-op moves and preserves identity when a missing tab is closed", () => {
		const document = baseDocument([file("one"), file("two")]);
		const noChange = moveTabToGroup(
			document,
			file("one"),
			{ area: "center", groupId: "center-a" },
			0,
		);
		expect(noChange).toEqual({ reason: "That tab is already at this position." });
		expect(
			moveTabToGroup(
				document,
				{ ...file("one"), path: "other.ts" },
				{ area: "center", groupId: "center-a" },
			),
		).toEqual({ reason: "That tab id belongs to another resource." });
		const remapped = withAvailablePlacementId(document, {
			...file("one"),
			path: "other.ts",
		});
		expect(remapped.id).not.toBe("one");
		expect(remapped.path).toBe("other.ts");
		expect(closeLayoutTab(document, "missing").document).toBe(document);
	});

	test("a delayed close follows semantic identity and never closes a reused placement id", () => {
		const captured: LayoutTerminalTab = {
			kind: "terminal",
			id: "reused-placement",
			name: "Terminal",
			tabKey: "terminal-one",
		};
		const movedPlacement = { ...captured, id: "moved-placement" };
		const document = baseDocument([movedPlacement]);
		const moved = closePlacedResource(document, captured).document;
		expect(findTabLocation(moved, movedPlacement.id)).toBeNull();

		const reused = baseDocument([{ ...file("replacement"), id: captured.id }]);
		expect(closePlacedResource(reused, captured).document).toBe(reused);
		expect(findTabLocation(reused, captured.id)).toEqual({
			area: "center",
			groupId: "center-a",
		});
	});

	test("side-scoped tool recovery never offers a tool the other side would receive", () => {
		let document = baseDocument();
		document = closeLayoutTab(document, "tool:files").document;
		document = closeLayoutTab(document, "tool:projects").document;

		expect(unplacedTools(document)).toContain("files");
		expect(unplacedTools(document)).toContain("projects");
		expect(unplacedToolsForRegion(document, "right")).toContain("files");
		expect(unplacedToolsForRegion(document, "right")).not.toContain("projects");
		expect(unplacedToolsForRegion(document, "left")).toEqual(["projects"]);

		const placedAgain = mutation(revealTool(document, "files", 6)).document;
		expect(unplacedToolsForRegion(placedAgain, "right")).not.toContain("files");
	});

	test("records singleton restore targets and reveals closed tools unfolded in place", () => {
		let document = baseDocument();
		document = mutation(setSideGroupFolded(document, "right", "right-a", true)).document;
		document = closeLayoutTab(document, "tool:files").document;
		expect(document.right.groups).toHaveLength(1);
		expect(document.right.groups[0]?.tabs).toEqual([]);
		expect(document.right.visible).toBe(true);
		expect(document.toolRestoreTargets.files).toEqual({
			region: "right",
			groupId: "right-a",
			index: 0,
		});
		expect(canShowSide(document, "right")).toBe(true);
		const revealed = mutation(showSide(document, "right", 6));
		expect(revealed.document.right.visible).toBe(true);
		expect(revealed.document.right.groups[0]?.folded).toBe(false);
		expect(findTabLocation(revealed.document, "tool:files")?.area).toBe("right");
		expect(revealed.focusTabId).toBe("tool:files");

		const missingRestoreMetadata = { ...document, toolRestoreTargets: {} };
		expect(canShowSide(missingRestoreMetadata, "right")).toBe(true);
		expect(
			findTabLocation(
				mutation(showSide(missingRestoreMetadata, "right", 6)).document,
				"tool:specs",
			),
		).not.toBeNull();

		const attention = reconcileAttention(revealed.document, undefined);
		const hidden = hideSide(revealed.document, "right", attention);
		expect(hidden.document.right.visible).toBe(false);
		expect(hidden.focusGroupId).toBe("center-a");
		expect(hidden.focusOnlyIfLost).toBe(true);
		expect(hidden.focusTabId).toBeUndefined();

		let atLimit = baseDocument();
		atLimit = mutation(
			moveTabToGroup(atLimit, toolTab("plan"), { area: "right", groupId: "right-a" }),
		).document;
		atLimit = closeLayoutTab(atLimit, "tool:plan").document;
		atLimit = mutation(setSideGroupFolded(atLimit, "right", "right-a", true)).document;
		const joined = mutation(revealTool(atLimit, "plan", 1));
		expect(joined.document.right.groups).toHaveLength(1);
		expect(joined.document.right.groups[0]?.folded).toBe(false);
		expect(joined.document.right.groups[0]?.tabs.map((tab) => tab.id)).toEqual([
			"tool:files",
			"tool:plan",
		]);

		const legacy = baseDocument();
		const legacyFilesGroup = legacy.right.groups[0];
		if (!legacyFilesGroup) throw new Error("missing legacy tool group fixture");
		legacy.right.groups[0] = {
			...legacyFilesGroup,
			tabs: [{ ...toolTab("files"), id: "legacy-files-placement" }],
		};
		const focusedLegacy = mutation(revealTool(legacy, "files", 6));
		expect(focusedLegacy.document).toBe(legacy);
		expect(focusedLegacy.focusTabId).toBe("legacy-files-placement");

		const collidingTerminal: LayoutTerminalTab = {
			kind: "terminal",
			id: "tool:review",
			name: "Terminal",
			tabKey: "collision",
		};
		const collision = baseDocument([collidingTerminal]);
		const collisionReveal = mutation(revealTool(collision, "review", 6));
		const collisionTabs = collectAllGroups(collisionReveal.document).flatMap((group) => group.tabs);
		expect(collisionTabs).toContainEqual(collidingTerminal);
		expect(collisionTabs.find((tab) => tab.kind === "tool" && tab.tool === "review")?.id).not.toBe(
			"tool:review",
		);
		expect(validateLayoutDocument(collisionReveal.document, 6)).toEqual([]);
	});

	test("blocks every new frame group at the side limit", () => {
		const document = baseDocument();
		expect(resizeSideRegion(document, "right", document.right.width)).toBe(document);
		expect(resizeSideGroups(document, "right", [100])).toBe(document);
		const blocked = createSideGroup(document, "right", toolTab("plan"), 1, 1);
		expect(isLayoutUnavailable(blocked)).toBe(true);
		const retainedSource = createSideGroup(document, "right", toolTab("files"), 0, 1);
		expect(retainedSource).toEqual({ reason: "This region is limited to 1 group." });

		let grown = mutation(createSideGroup(document, "right", toolTab("plan"), 1, 2)).document;
		expect(createSideGroup(grown, "right", toolTab("files"), grown.right.groups.length, 1)).toEqual(
			{ reason: "This region is limited to 1 group." },
		);
		expect(grown.right.groups).toHaveLength(2);
		expect(grown.right.groups.map((group) => group.tabs[0]?.id)).toEqual([
			"tool:files",
			"tool:plan",
		]);
		expect(grown.right.groups.map((group) => group.weight)).toEqual([0.5, 0.5]);
		expect(validateLayoutDocument(grown, 1)).toContain("Too many right groups.");
		const foldedId = grown.right.groups[0]?.id;
		if (!foldedId) throw new Error("missing folded group fixture");
		grown = mutation(setSideGroupFolded(grown, "right", foldedId, true)).document;
		grown = resizeSideGroups(grown, "right", [5, 95]);
		expect(grown.right.groups[0]?.weight).toBe(0.5);
		expect(grown.right.groups[1]?.weight).toBe(0.5);
		expect(validateLayoutDocument(grown, 2)).toEqual([]);
		grown = mutation(setSideGroupFolded(grown, "right", foldedId, false)).document;
		grown = resizeSideGroups(grown, "right", [Number.MAX_VALUE, Number.MAX_VALUE]);
		expect(grown.right.groups.map((group) => group.weight)).toEqual([0.5, 0.5]);

		grown = resizeSideRegion(grown, "right", 0.7);
		grown = resizeSideRegion(grown, "left", 0.7);
		expect(grown.left.width + grown.right.width).toBeLessThan(1);
		expect(validateLayoutDocument(grown, 2)).toEqual([]);
	});

	test("inserts side groups at boundaries while retaining the source frame slot", () => {
		let document = baseDocument();
		document = mutation(createSideGroup(document, "right", toolTab("plan"), 1, 6)).document;
		document = mutation(createSideGroup(document, "right", toolTab("review"), 2, 6)).document;

		document = mutation(createSideGroup(document, "right", toolTab("files"), 2, 6)).document;
		expect(document.right.groups.map((group) => group.tabs[0]?.id)).toEqual([
			undefined,
			"tool:plan",
			"tool:files",
			"tool:review",
		]);

		document = mutation(createSideGroup(document, "right", toolTab("files"), 3, 6)).document;
		expect(document.right.groups.map((group) => group.tabs[0]?.id)).toEqual([
			undefined,
			"tool:plan",
			undefined,
			"tool:files",
			"tool:review",
		]);

		let joined = baseDocument();
		joined = mutation(
			moveTabToGroup(joined, toolTab("plan"), { area: "right", groupId: "right-a" }),
		).document;
		const splitBelow = mutation(createSideGroup(joined, "right", toolTab("files"), 1, 6));
		expect(splitBelow.document.right.groups.map((group) => group.tabs[0]?.id)).toEqual([
			"tool:plan",
			"tool:files",
		]);
	});

	test("reconciles removed selection and focus to the nearest survivor", () => {
		const previous = baseDocument([file("one"), file("two"), file("three")]);
		const attention: LayoutAttention = {
			selectedByGroup: { "center-a": "two", "left-a": "tool:projects", "right-a": "tool:files" },
			lastFocusedCenterGroupId: "center-a",
			lastFocusedSideGroupId: { left: "left-a", right: "right-a" },
			navigationClockByGroup: { "center-a": 7 },
		};
		const next = closeLayoutTab(previous, "two").document;
		const reconciled = reconcileAttention(next, attention, previous);
		expect(reconciled.selectedByGroup["center-a"]).toBe("three");
		expect(reconciled.navigationClockByGroup["center-a"]).toBe(7);
		expect(selectTab(reconciled, { area: "center", groupId: "center-a" }, "three")).toBe(
			reconciled,
		);
		const repeatedNavigation = selectTab(
			reconciled,
			{ area: "center", groupId: "center-a" },
			"three",
			true,
			true,
		);
		expect(repeatedNavigation.navigationClockByGroup["center-a"]).toBe(8);
		const navigated = selectTab(reconciled, { area: "center", groupId: "center-a" }, "one");
		expect(navigated.navigationClockByGroup["center-a"]).toBe(8);
		const passivelySelected = selectTab(
			reconciled,
			{ area: "center", groupId: "center-a" },
			"one",
			false,
		);
		expect(passivelySelected.selectedByGroup["center-a"]).toBe("one");
		expect(passivelySelected.navigationClockByGroup["center-a"]).toBe(7);
	});

	test("adopts source tool selections without replacing a selected resource", () => {
		const document = baseDocument();
		const right = document.right.groups[0];
		if (!right) throw new Error("missing right group");
		right.tabs = [toolTab("specs"), toolTab("files")];
		const source = reconcileAttention(document, undefined);
		const target = {
			...source,
			selectedByGroup: { ...source.selectedByGroup, "right-a": "tool:specs" },
		};
		const sourceSelection = {
			...source,
			selectedByGroup: { ...source.selectedByGroup, "right-a": "tool:files" },
		};

		expect(
			adoptToolSelections(target, document, sourceSelection, document).selectedByGroup["right-a"],
		).toBe("tool:files");

		const mixedDocument = structuredClone(document);
		const mixedRight = mixedDocument.right.groups[0];
		if (!mixedRight) throw new Error("missing right group");
		mixedRight.tabs.push({
			kind: "terminal",
			id: "terminal:right",
			name: "Terminal",
			tabKey: "right-terminal",
		});
		const terminalSelection = {
			...target,
			selectedByGroup: { ...target.selectedByGroup, "right-a": "terminal:right" },
		};
		expect(adoptToolSelections(terminalSelection, mixedDocument, sourceSelection, document)).toBe(
			terminalSelection,
		);
	});

	test("tool selection adoption requires placement and respects the selected group set", () => {
		const document = baseDocument();
		const right = document.right.groups[0];
		const left = document.left.groups[0];
		if (!right || !left) throw new Error("missing side group");
		right.tabs = [toolTab("specs"), toolTab("files")];
		left.tabs = [toolTab("projects"), toolTab("plan")];
		const source = reconcileAttention(document, undefined);
		const target = {
			...source,
			selectedByGroup: {
				...source.selectedByGroup,
				"right-a": "tool:specs",
				"left-a": "tool:projects",
			},
		};
		const sourceSelection = {
			...source,
			selectedByGroup: {
				...source.selectedByGroup,
				"right-a": "tool:files",
				"left-a": "tool:plan",
			},
		};
		const targetWithoutFiles = structuredClone(document);
		const targetRight = targetWithoutFiles.right.groups[0];
		if (!targetRight) throw new Error("missing right group");
		targetRight.tabs = [toolTab("specs")];
		expect(
			adoptToolSelections(target, targetWithoutFiles, sourceSelection, document).selectedByGroup[
				"right-a"
			],
		).toBe("tool:specs");

		const selected = adoptToolSelections(
			target,
			document,
			sourceSelection,
			document,
			new Set(["right-a"]),
		);
		expect(selected.selectedByGroup["right-a"]).toBe("tool:files");
		expect(selected.selectedByGroup["left-a"]).toBe("tool:projects");
	});

	test("tool selection adoption preserves identity when nothing changes", () => {
		const document = baseDocument();
		const attention = reconcileAttention(document, undefined);
		expect(adoptToolSelections(attention, document, attention, document)).toBe(attention);
	});

	test("changed tool selections include only newly selected tool tabs", () => {
		const document = baseDocument();
		const right = document.right.groups[0];
		if (!right) throw new Error("missing right group");
		right.tabs = [toolTab("specs"), toolTab("files")];
		document.bottom = {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [
				{
					id: "bottom-a",
					weight: 1,
					folded: false,
					tabs: [
						{
							kind: "terminal",
							id: "terminal:bottom",
							name: "Terminal",
							tabKey: "bottom-terminal",
						},
						{
							kind: "terminal",
							id: "terminal:bottom-other",
							name: "Other terminal",
							tabKey: "bottom-other",
						},
					],
				},
			],
		};
		const previous: LayoutAttention = {
			selectedByGroup: { "right-a": "tool:specs", "bottom-a": "terminal:bottom" },
			lastFocusedCenterGroupId: "center-a",
			lastFocusedSideGroupId: {},
			navigationClockByGroup: {},
		};
		const next = {
			...previous,
			selectedByGroup: { "right-a": "tool:files", "bottom-a": "terminal:bottom-other" },
		};
		expect(changedToolSelections(previous, next, document)).toEqual(new Set(["right-a"]));
		expect(changedToolSelections(previous, previous, document)).toEqual(new Set());
		expect(changedToolSelections(undefined, next, document)).toEqual(new Set(["right-a"]));
	});

	test("attention tracks bottom selection and last focus without affecting center navigation", () => {
		const document = baseDocument([file("one")]);
		document.bottom = {
			visible: true,
			height: 0.3,
			alignment: "center",
			groups: [
				{
					id: "bottom-a",
					weight: 1,
					folded: false,
					tabs: [{ kind: "terminal", id: "terminal:t1", name: "Terminal", tabKey: "t1" }],
				},
			],
		};
		const initial = reconcileAttention(document, undefined);
		const selected = selectTab(initial, { area: "bottom", groupId: "bottom-a" }, "terminal:t1");
		expect(selected.selectedByGroup["bottom-a"]).toBe("terminal:t1");
		expect(selected.lastFocusedSideGroupId.bottom).toBe("bottom-a");
		expect(selected.lastFocusedCenterGroupId).toBe("center-a");
		expect(selected.navigationClockByGroup["center-a"]).toBe(0);
	});

	test("attention reconciliation treats opaque group ids as data, not object prototype keys", () => {
		const document = baseDocument([file("one")]);
		document.center.id = "__proto__";
		const reconciled = reconcileAttention(document, undefined);
		expect(Object.getPrototypeOf(reconciled.selectedByGroup)).toBeNull();
		expect(Object.getPrototypeOf(reconciled.lastFocusedSideGroupId)).toBeNull();
		expect(Object.getPrototypeOf(reconciled.navigationClockByGroup)).toBeNull();
		expect(Object.getOwnPropertyDescriptor(reconciled.selectedByGroup, "__proto__")?.value).toBe(
			"one",
		);
		expect(Object.hasOwn(reconciled.selectedByGroup, "__proto__")).toBe(true);

		const constructorDocument = baseDocument([file("one")]);
		constructorDocument.center.id = "constructor";
		const fromUntrustedPlainObjects = reconcileAttention(constructorDocument, {
			selectedByGroup: {},
			lastFocusedCenterGroupId: "constructor",
			lastFocusedSideGroupId: {},
			navigationClockByGroup: {},
		});
		expect(
			Object.getOwnPropertyDescriptor(fromUntrustedPlainObjects.selectedByGroup, "constructor")
				?.value,
		).toBe("one");
		expect(
			Object.getOwnPropertyDescriptor(
				fromUntrustedPlainObjects.navigationClockByGroup,
				"constructor",
			)?.value,
		).toBe(0);
	});

	test("session pruning removes the chat, its TODO and resource tabs without touching neighbors", () => {
		const document = baseDocument([
			file("one"),
			{ kind: "chat", id: "chat", name: "Chat", sessionId: "session" },
			resource("scout"),
			{ ...resource("other"), sessionId: "neighbor" },
			{
				kind: "document",
				id: "todo",
				name: "TODO",
				documentKind: "todo-plan",
				sourceId: "session",
				docPath: "TODO.md",
			},
		]);
		const pruned = removeSessionLayoutTabs(document, "session");
		expect(collectCenterGroups(pruned.center).flatMap((group) => group.tabs)).toEqual([
			file("one"),
			{ ...resource("other"), sessionId: "neighbor" },
		]);
	});

	test("built-in presets carry the approved bottom topology", () => {
		const balanced = BUILTIN_LAYOUT_PRESETS.find((preset) => preset.id === "balanced");
		const focus = BUILTIN_LAYOUT_PRESETS.find((preset) => preset.id === "focus");
		const review = BUILTIN_LAYOUT_PRESETS.find((preset) => preset.id === "review");
		expect(balanced?.bottom).toMatchObject({
			visible: true,
			height: 0.3,
			alignment: "center",
		});
		expect(balanced?.bottom.groups).toHaveLength(1);
		expect(focus?.bottom.visible).toBe(false);
		expect(focus?.bottom.groups).toHaveLength(1);
		expect(review?.bottom).toMatchObject({ visible: true, alignment: "center" });
		expect(review?.bottom.groups).toHaveLength(1);
	});

	test("successful generated mutation sequences preserve every layout invariant", () => {
		const directions = ["left", "right", "up", "down"] as const;
		const tools = ["projects", "specs", "files", "plan", "review"] as const;
		for (const initialSeed of [1, 7, 29, 97, 313]) {
			let seed = initialSeed;
			const random = () => {
				seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
				return seed;
			};
			const pick = <T>(values: readonly T[]): T | undefined => values[random() % values.length];
			const terminal: LayoutTerminalTab = {
				kind: "terminal",
				id: `terminal:${initialSeed}`,
				name: `Terminal ${initialSeed}`,
				tabKey: `t${initialSeed}`,
			};
			let document = baseDocument([file(`seed-${initialSeed}`), terminal]);
			let fileNumber = 0;

			for (let step = 0; step < 120; step += 1) {
				const centerGroups = collectCenterGroups(document.center);
				const allGroups = collectAllGroups(document);
				const allTabs = allGroups.flatMap((group) => group.tabs);
				let result: LayoutOperationResult;
				switch (random() % 8) {
					case 0: {
						const group = pick(centerGroups);
						if (!group) continue;
						result = openCenterTab(
							document,
							file(`generated-${initialSeed}-${fileNumber++}`),
							group.id,
							random() % 2 === 0 ? "preview" : "keep",
						);
						break;
					}
					case 1: {
						const group = pick(centerGroups);
						const direction = pick(directions);
						const tab = group ? pick(group.tabs) : undefined;
						if (!group || !direction || !tab) continue;
						result = splitCenterGroup(document, group.id, direction, tab);
						break;
					}
					case 2: {
						const tab = pick(allTabs);
						const targets = allGroups.filter(
							(group) => tab?.kind !== "tool" || group.location.area !== "center",
						);
						const target = pick(targets);
						if (!tab || !target) continue;
						result = moveTabToGroup(document, tab, target.location, random() % 4);
						break;
					}
					case 3: {
						const tab = pick(centerGroups.flatMap((group) => group.tabs));
						if (!tab) continue;
						result = closeLayoutTab(document, tab.id);
						break;
					}
					case 4: {
						const tab = pick(allTabs.filter((candidate) => candidate.kind !== "file"));
						const side = random() % 2 === 0 ? "left" : "right";
						if (!tab || (tab.kind !== "tool" && tab.kind !== "terminal")) continue;
						result = createSideGroup(document, side, tab, random() % 8, 6);
						break;
					}
					case 5: {
						const side = random() % 2 === 0 ? "left" : "right";
						const group = pick(document[side].groups);
						if (!group) continue;
						result = setSideGroupFolded(document, side, group.id, !group.folded);
						break;
					}
					case 6: {
						const tool = pick(tools);
						if (!tool) continue;
						result = revealTool(document, tool, 6);
						break;
					}
					default: {
						const side = random() % 2 === 0 ? "left" : "right";
						result = { document: setSideVisibility(document, side, !document[side].visible) };
					}
				}
				if (!isLayoutUnavailable(result)) document = result.document;
				expect(validateLayoutDocument(document, 6)).toEqual([]);
			}
		}
	});

	test("validator rejects a visible bottom region without a structural slot", () => {
		const document = baseDocument([file("one")]);
		document.bottom.visible = true;
		expect(validateLayoutDocument(document, 6, 3)).toContain(
			"Visible bottom region requires a group.",
		);
	});

	test("validator catches duplicate placement and illegal side content", () => {
		const document = baseDocument([file("one")]);
		document.right.groups[0]?.tabs.push({
			kind: "terminal",
			id: "one",
			name: "duplicate",
			tabKey: "t1",
		});
		document.left.groups[0]?.tabs.push({
			kind: "terminal",
			id: "terminal:alias",
			name: "canonical duplicate",
			tabKey: "t1",
		});
		const errors = validateLayoutDocument(document, 6);
		expect(errors).toContain("Duplicate tab placement: one");
		expect(errors).toContain("Duplicate canonical resource: terminal");
		expect(collectAllGroups(document)).toHaveLength(3);
	});
});

describe("hiding and restoring every pane", () => {
	const terminal: LayoutTerminalTab = {
		kind: "terminal",
		id: "terminal:one",
		tabKey: "one",
		name: "Terminal 1",
	};

	function leftAndBottom(): WorkspaceLayoutDocument {
		const document = baseDocument([file("one")]);
		document.right.visible = false;
		document.bottom = {
			...document.bottom,
			visible: true,
			groups: [{ id: "bottom-a", weight: 1, folded: false, tabs: [terminal] }],
		};
		return document;
	}

	test("the first toggle hides exactly the shown panes and remembers them; the next restores those", () => {
		const document = leftAndBottom();
		const attention = reconcileAttention(document, undefined);
		const hidden = toggleAuxiliaryPanels(document, attention, [], 6, 3);
		if (!hidden) throw new Error("expected the panes to hide");
		expect(shownAuxiliaryRegions(hidden.document)).toEqual([]);
		expect(hidden.panelsToRestore).toEqual(["left", "bottom"]);
		expect(hidden.focusGroupId).toBe("center-a");
		expect(hidden.focusTabId).toBe("one");
		expect(hidden.focusOnlyIfLost).toBe(true);
		expect(hidden.document.right).toBe(document.right);

		const restored = toggleAuxiliaryPanels(
			hidden.document,
			attention,
			hidden.panelsToRestore,
			6,
			3,
		);
		if (!restored) throw new Error("expected the panes to come back");
		expect(shownAuxiliaryRegions(restored.document)).toEqual(["left", "bottom"]);
		expect(restored.document.right.visible).toBe(false);
		expect(restored.panelsToRestore).toEqual([]);
		expect(restored.focusGroupId).toBeUndefined();
		expect(restored.select).toEqual([
			{ location: { area: "left", groupId: "left-a" }, tabId: "tool:projects" },
			{ location: { area: "bottom", groupId: "bottom-a" }, tabId: "terminal:one" },
		]);
	});

	test("a pane whose every group is folded counts as hidden, as for the side and bottom toggles", () => {
		const document = leftAndBottom();
		const group = document.bottom.groups[0];
		if (!group) throw new Error("Missing group fixture");
		group.folded = true;
		const hidden = hideAuxiliaryPanels(document, reconcileAttention(document, undefined), []);
		expect(hidden?.panelsToRestore).toEqual(["left"]);
		expect(hidden?.document.bottom).toBe(document.bottom);
	});

	test("with nothing shown and nothing remembered a toggle shows the left and right panes", () => {
		const document = leftAndBottom();
		document.left.visible = false;
		document.bottom.visible = false;
		const shown = toggleAuxiliaryPanels(
			document,
			reconcileAttention(document, undefined),
			[],
			6,
			3,
		);
		expect(shown && shownAuxiliaryRegions(shown.document)).toEqual(["left", "right"]);
		expect(shown?.panelsToRestore).toEqual([]);
	});

	test("restoring a pane that lost its tool reveals an eligible one and selects it, as Mod+B does", () => {
		const document = mutation(closeLayoutTab(baseDocument(), "tool:projects")).document;
		document.left.visible = false;
		document.right.visible = false;
		const restored = toggleAuxiliaryPanels(
			document,
			reconcileAttention(document, undefined),
			["left"],
			6,
			3,
		);
		if (!restored) throw new Error("expected the left pane to come back");
		expect(findTabLocation(restored.document, "tool:projects")?.area).toBe("left");
		expect(shownAuxiliaryRegions(restored.document)).toEqual(["left"]);
		expect(restored.select.map(({ tabId }) => tabId)).toEqual(["tool:projects"]);
	});

	test("the hide half never restores: with nothing shown it does nothing, and it adds to the memory", () => {
		const document = leftAndBottom();
		const attention = reconcileAttention(document, undefined);
		const hidden = hideAuxiliaryPanels(document, attention, []);
		if (!hidden) throw new Error("expected the panes to hide");
		expect(hideAuxiliaryPanels(hidden.document, attention, hidden.panelsToRestore)).toBeNull();
		expect(hideAuxiliaryPanels(document, attention, ["right"])?.panelsToRestore).toEqual([
			"left",
			"right",
			"bottom",
		]);
	});

	test("the memory survives while every pane stays hidden and clears once any pane shows", () => {
		const document = leftAndBottom();
		const hidden = hideAuxiliaryPanels(document, reconcileAttention(document, undefined), []);
		if (!hidden) throw new Error("expected the panes to hide");
		const remembered = hidden.panelsToRestore;
		expect(keptPanelsToRestore(remembered, hidden.document)).toBe(remembered);
		const reopened = setSideVisibility(hidden.document, "right", true);
		expect(keptPanelsToRestore(remembered, reopened)).toEqual([]);
		const none: readonly ("left" | "right" | "bottom")[] = [];
		expect(keptPanelsToRestore(none, document)).toBe(none);
	});
});
