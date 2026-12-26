import type { MessageKey } from "@thinkrail/locales";
import { currentTranslator, type Translator, t } from "@thinkrail/locales/react";
import {
	changesTabName,
	chatDisplayName,
	diffTabName,
	isMessageKey,
	isPreviewCompatibleTabKind,
	type LayoutAttention,
	layoutResourceIdentity,
	nullProto,
	planDocumentName,
	randomId,
	readLayoutNavigationClock,
	readLayoutSelection,
	resourceTabName,
	terminalName,
} from "../../lib";
import type {
	LayoutAuxiliaryRegion,
	LayoutBottomAlignment,
	LayoutBottomRegion,
	LayoutCenterGroup,
	LayoutCenterNode,
	LayoutCenterSplit,
	LayoutCenterTab,
	LayoutSideGroup,
	LayoutSideRegion,
	LayoutSideTab,
	LayoutTab,
	LayoutToolId,
	LayoutToolTab,
	WorkspaceLayoutDocument,
} from "./types";

export const LAYOUT_LIMITS = {
	maxCenterGroups: 4,
	maxDepth: 8,
	maxTabs: 256,
	maxSideGroupsSafety: 32,
	minCenterWidth: 320,
	minCenterHeight: 180,
	minSideBodyHeight: 120,
	minBottomBodyHeight: 120,
	minBottomGroupWidth: 160,
	auxiliaryHeaderHeight: 32,
	initialBottomHeight: 0.3,
	maxBottomHeight: 0.7,
} as const;

export type LayoutSide = "left" | "right";
export type LayoutAuxiliary = LayoutAuxiliaryRegion;
export type CenterSplitDirection = "left" | "right" | "up" | "down";
export type LayoutGroupLocation =
	| { area: "center"; groupId: string }
	| { area: LayoutAuxiliaryRegion; groupId: string };

export type { LayoutAttention } from "../../lib";

export interface LayoutMutationResult {
	document: WorkspaceLayoutDocument;
	focusGroupId?: string;
	focusTabId?: string;
	focusOnlyIfLost?: true;
}

export interface LayoutUnavailable {
	reason: string;
}

export type LayoutOperationResult = LayoutMutationResult | LayoutUnavailable;

export function isLayoutUnavailable(result: LayoutOperationResult): result is LayoutUnavailable {
	return "reason" in result;
}

export function createLayoutId(prefix: string): string {
	return randomId(prefix);
}

export const LAYOUT_TOOLS: readonly LayoutToolId[] = [
	"projects",
	"specs",
	"files",
	"review",
	"plan",
	"artifacts",
	"context",
	"resources",
];

export const LAYOUT_TOOL_DEFAULT_SIDES: Record<LayoutToolId, LayoutSide> = {
	projects: "left",
	specs: "right",
	files: "right",
	review: "right",
	plan: "right",
	artifacts: "right",
	context: "right",
	resources: "right",
};

const LAYOUT_TOOL_NAMES: Record<LayoutToolId, string> = {
	projects: "Projects",
	specs: "Specs",
	files: "Files",
	review: "Review",
	plan: "TODO List",
	artifacts: "Artifacts",
	context: "Context",
	resources: "Resources",
};

const LAYOUT_TOOL_NAME_KEYS = {
	projects: "workbench.tool.projects",
	specs: "workbench.tool.specs",
	files: "workbench.tool.files",
	review: "workbench.tool.review",
	plan: "workbench.tool.plan",
	artifacts: "workbench.tool.artifacts",
	context: "workbench.tool.context",
	resources: "workbench.tool.resources",
} as const satisfies Record<LayoutToolId, MessageKey>;

export type ChatFirstPrompts = Readonly<Record<string, string>>;

const NO_FIRST_PROMPTS: ChatFirstPrompts = {};

export function layoutTabName(
	t: Translator,
	tab: LayoutTab,
	chatFirstPrompts: ChatFirstPrompts = NO_FIRST_PROMPTS,
): string {
	switch (tab.kind) {
		case "tool":
			return t(LAYOUT_TOOL_NAME_KEYS[tab.tool]);
		case "chat":
			return chatDisplayName(t, tab.name, chatFirstPrompts[tab.sessionId]);
		case "terminal":
			return terminalName(t, tab.name);
		case "changes":
			return changesTabName(t, tab.scope);
		case "diff":
			return tab.before === undefined ? diffTabName(t, tab.scope, tab.path) : tab.name;
		case "document":
			return planDocumentName(t, chatDisplayName(t, tab.name, chatFirstPrompts[tab.sourceId]));
		case "extension":
			return tab.name || (isMessageKey(tab.titleKey) ? t(tab.titleKey) : tab.panel);
		case "file":
			return tab.name;
		case "resource":
			return resourceTabName(t, tab);
	}
}

export function toolTab(tool: LayoutToolId): LayoutToolTab {
	return { kind: "tool", id: `tool:${tool}`, name: LAYOUT_TOOL_NAMES[tool], tool };
}

export function collectCenterGroups(node: LayoutCenterNode): LayoutCenterGroup[] {
	if (node.kind === "group") return [node];
	return [...collectCenterGroups(node.children[0]), ...collectCenterGroups(node.children[1])];
}

export function collectAllGroups(document: WorkspaceLayoutDocument): Array<{
	location: LayoutGroupLocation;
	tabs: LayoutTab[];
	folded: boolean;
}> {
	return [
		...collectCenterGroups(document.center).map((group) => ({
			location: { area: "center" as const, groupId: group.id },
			tabs: group.tabs,
			folded: false,
		})),
		...document.left.groups.map((group) => ({
			location: { area: "left" as const, groupId: group.id },
			tabs: group.tabs,
			folded: group.folded,
		})),
		...document.right.groups.map((group) => ({
			location: { area: "right" as const, groupId: group.id },
			tabs: group.tabs,
			folded: group.folded,
		})),
		...document.bottom.groups.map((group) => ({
			location: { area: "bottom" as const, groupId: group.id },
			tabs: group.tabs,
			folded: group.folded,
		})),
	];
}

export function findTabLocation(
	document: WorkspaceLayoutDocument,
	tabId: string,
): LayoutGroupLocation | null {
	for (const group of collectAllGroups(document)) {
		if (group.tabs.some((tab) => tab.id === tabId)) return group.location;
	}
	return null;
}

export function findLayoutTab(document: WorkspaceLayoutDocument, tabId: string): LayoutTab | null {
	for (const group of collectAllGroups(document)) {
		const tab = group.tabs.find((candidate) => candidate.id === tabId);
		if (tab) return tab;
	}
	return null;
}

export function withAvailablePlacementId<T extends LayoutTab>(
	document: WorkspaceLayoutDocument,
	tab: T,
): T {
	const exact = findLayoutTab(document, tab.id);
	if (!exact || layoutResourceIdentity(exact) === layoutResourceIdentity(tab)) return tab;
	let id = createLayoutId(`${tab.kind}-placement`);
	while (findLayoutTab(document, id)) id = createLayoutId(`${tab.kind}-placement`);
	return { ...tab, id };
}

export function findCenterGroup(node: LayoutCenterNode, groupId: string): LayoutCenterGroup | null {
	if (node.kind === "group") return node.id === groupId ? node : null;
	return findCenterGroup(node.children[0], groupId) ?? findCenterGroup(node.children[1], groupId);
}

export function findAuxiliaryGroup(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	groupId: string,
): LayoutSideGroup | null {
	return document[region].groups.find((group) => group.id === groupId) ?? null;
}

export function findSideGroup(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	groupId: string,
): LayoutSideGroup | null {
	return findAuxiliaryGroup(document, side, groupId);
}

export function primaryCenterGroupId(document: WorkspaceLayoutDocument): string {
	let node = document.center;
	while (node.kind === "split") node = node.children[0];
	return node.id;
}

function updateCenterGroup(
	node: LayoutCenterNode,
	groupId: string,
	update: (group: LayoutCenterGroup) => LayoutCenterGroup,
): LayoutCenterNode {
	if (node.kind === "group") return node.id === groupId ? update(node) : node;
	const first = updateCenterGroup(node.children[0], groupId, update);
	const second = updateCenterGroup(node.children[1], groupId, update);
	if (first === node.children[0] && second === node.children[1]) return node;
	return { ...node, children: [first, second] };
}

function replaceCenterGroup(
	node: LayoutCenterNode,
	groupId: string,
	replacement: LayoutCenterNode,
): LayoutCenterNode {
	if (node.kind === "group") return node.id === groupId ? replacement : node;
	return {
		...node,
		children: [
			replaceCenterGroup(node.children[0], groupId, replacement),
			replaceCenterGroup(node.children[1], groupId, replacement),
		],
	};
}

function removeCenterGroup(node: LayoutCenterNode, groupId: string): LayoutCenterNode | null {
	if (node.kind === "group") return node.id === groupId ? null : node;
	const first = removeCenterGroup(node.children[0], groupId);
	const second = removeCenterGroup(node.children[1], groupId);
	if (!first) return second;
	if (!second) return first;
	return { ...node, children: [first, second] };
}

function normalizeWeights(weights: [number, number]): [number, number] {
	const first = Number.isFinite(weights[0]) && weights[0] > 0 ? weights[0] : 1;
	const second = Number.isFinite(weights[1]) && weights[1] > 0 ? weights[1] : 1;
	const total = first + second;
	return Number.isFinite(total) ? [first / total, second / total] : [0.5, 0.5];
}

function withGroupTabs(
	group: LayoutCenterGroup,
	tabs: LayoutCenterTab[],
	previewTabId?: string,
): LayoutCenterGroup {
	const base: LayoutCenterGroup = { kind: "group", id: group.id, tabs };
	return previewTabId ? { ...base, previewTabId } : base;
}

function removeTabFromCenter(
	node: LayoutCenterNode,
	tabId: string,
): { node: LayoutCenterNode; sourceGroupId: string | null } {
	let sourceGroupId: string | null = null;
	const next = mapCenter(node, (group) => {
		if (!group.tabs.some((tab) => tab.id === tabId)) return group;
		sourceGroupId = group.id;
		const tabs = group.tabs.filter((tab) => tab.id !== tabId);
		return withGroupTabs(
			group,
			tabs,
			group.previewTabId === tabId ? undefined : group.previewTabId,
		);
	});
	return { node: next, sourceGroupId };
}

function mapCenter(
	node: LayoutCenterNode,
	map: (group: LayoutCenterGroup) => LayoutCenterGroup,
): LayoutCenterNode {
	if (node.kind === "group") return map(node);
	return {
		...node,
		children: [mapCenter(node.children[0], map), mapCenter(node.children[1], map)],
	};
}

function removeTabFromSide(region: LayoutSideRegion, tabId: string): LayoutSideRegion {
	if (!region.groups.some((group) => group.tabs.some((tab) => tab.id === tabId))) return region;
	return {
		...region,
		groups: region.groups.map((group) => ({
			...group,
			tabs: group.tabs.filter((tab) => tab.id !== tabId),
		})),
	};
}

function removeTabFromBottom(region: LayoutBottomRegion, tabId: string): LayoutBottomRegion {
	if (!region.groups.some((group) => group.tabs.some((tab) => tab.id === tabId))) return region;
	return {
		...region,
		groups: region.groups.map((group) => ({
			...group,
			tabs: group.tabs.filter((tab) => tab.id !== tabId),
		})),
	};
}

function removeTabEverywhere(
	document: WorkspaceLayoutDocument,
	tabId: string,
): WorkspaceLayoutDocument {
	const centerResult = removeTabFromCenter(document.center, tabId);
	return {
		...document,
		center: centerResult.node,
		left: removeTabFromSide(document.left, tabId),
		right: removeTabFromSide(document.right, tabId),
		bottom: removeTabFromBottom(document.bottom, tabId),
	};
}

export function removeLayoutGroup(
	t: Translator,
	document: WorkspaceLayoutDocument,
	location: LayoutGroupLocation,
): LayoutOperationResult {
	if (location.area === "center") {
		const groups = collectCenterGroups(document.center);
		if (groups.length === 1) return { reason: t("workbench.layout.finalCenterGroup") };
		const sourceIndex = groups.findIndex((group) => group.id === location.groupId);
		if (sourceIndex < 0) return { reason: t("workbench.layout.centerGroupMissing") };
		const source = groups[sourceIndex];
		const target = groups[sourceIndex > 0 ? sourceIndex - 1 : 1];
		if (!source || !target) return { reason: t("workbench.layout.centerGroupMissing") };
		const moved = updateCenterGroup(document.center, target.id, (group) =>
			withGroupTabs(
				group,
				[...group.tabs, ...source.tabs],
				group.previewTabId ?? source.previewTabId,
			),
		);
		const center = removeCenterGroup(moved, source.id);
		if (!center) return { reason: t("workbench.layout.finalCenterGroup") };
		const focusTab = source.tabs[0] ?? target.tabs[0];
		return {
			document: { ...document, center },
			focusGroupId: target.id,
			...(focusTab ? { focusTabId: focusTab.id } : {}),
		};
	}
	const region = document[location.area];
	const sourceIndex = region.groups.findIndex((group) => group.id === location.groupId);
	if (sourceIndex < 0) return { reason: t("workbench.layout.auxiliaryGroupMissing") };
	const source = region.groups[sourceIndex];
	if (!source) return { reason: t("workbench.layout.auxiliaryGroupMissing") };
	if (region.groups.length === 1) {
		if (source.tabs.length > 0) return { reason: t("workbench.layout.groupNotEmpty") };
		const centerId = primaryCenterGroupId(document);
		return {
			document: {
				...document,
				[location.area]: { ...region, visible: false, groups: [] },
			},
			focusGroupId: centerId,
		};
	}
	const target = [sourceIndex - 1, sourceIndex + 1]
		.map((index) => region.groups[index])
		.find(
			(candidate) =>
				candidate !== undefined &&
				source.tabs.every((tab) => canJoinAuxiliaryGroup(candidate, tab)),
		);
	if (!target) return { reason: t("workbench.layout.groupNotEmpty") };
	const groups = region.groups
		.filter((group) => group.id !== source.id)
		.map((group) =>
			group.id === target.id
				? { ...group, weight: group.weight + source.weight, tabs: [...group.tabs, ...source.tabs] }
				: group,
		);
	const total = groups.reduce((sum, group) => sum + group.weight, 0);
	const normalized = groups.map((group) => ({ ...group, weight: group.weight / total }));
	const focusTab = source.tabs[0] ?? target.tabs[0];
	return {
		document: {
			...document,
			[location.area]: { ...region, groups: normalized },
		},
		focusGroupId: target.id,
		...(focusTab ? { focusTabId: focusTab.id } : {}),
	};
}

function replacePlacedCenterTab(
	document: WorkspaceLayoutDocument,
	tabId: string,
	replacement: LayoutCenterTab,
): WorkspaceLayoutDocument {
	const center = mapCenter(document.center, (group) => {
		const index = group.tabs.findIndex((tab) => tab.id === tabId);
		return index < 0 ? group : { ...group, tabs: group.tabs.with(index, replacement) };
	});
	if (replacement.kind !== "terminal") {
		return center === document.center ? document : { ...document, center };
	}
	const replaceInAuxiliary = <T extends LayoutSideRegion | LayoutBottomRegion>(region: T): T => {
		let changed = false;
		const groups = region.groups.map((group) => {
			const index = group.tabs.findIndex((tab) => tab.id === tabId);
			if (index < 0) return group;
			changed = true;
			return { ...group, tabs: group.tabs.with(index, replacement) };
		});
		return changed ? { ...region, groups } : region;
	};
	const left = replaceInAuxiliary(document.left);
	const right = replaceInAuxiliary(document.right);
	const bottom = replaceInAuxiliary(document.bottom);
	return center === document.center &&
		left === document.left &&
		right === document.right &&
		bottom === document.bottom
		? document
		: { ...document, center, left, right, bottom };
}

export function findPlacedResource(
	document: WorkspaceLayoutDocument,
	tab: LayoutTab,
): LayoutTab | null {
	const identity = layoutResourceIdentity(tab);
	return (
		collectAllGroups(document)
			.flatMap((group) => group.tabs)
			.find((candidate) => layoutResourceIdentity(candidate) === identity) ?? null
	);
}

const totalWeight = (groups: readonly LayoutSideGroup[]) =>
	groups.reduce((sum, group) => sum + group.weight, 0);

function weighted(groups: readonly LayoutSideGroup[], total: number): LayoutSideGroup[] {
	const scale = total / totalWeight(groups);
	return groups.map((group) => ({ ...group, weight: group.weight * scale }));
}

function withoutEmptyGroup(
	document: WorkspaceLayoutDocument,
	area: LayoutAuxiliaryRegion,
	groupId: string,
): WorkspaceLayoutDocument {
	const region = document[area];
	if (region.groups.some((group) => group.id === groupId && group.tabs.length > 0)) return document;
	const groups = weighted(
		region.groups.filter((group) => group.id !== groupId),
		1,
	);
	return {
		...document,
		[area]: { ...region, groups, visible: region.visible && groups.length > 0 },
	};
}

function withoutTabs(
	document: WorkspaceLayoutDocument,
	gone: (tab: LayoutTab) => boolean,
	groupGone: (area: LayoutAuxiliaryRegion, group: LayoutSideGroup) => boolean = () => false,
): WorkspaceLayoutDocument {
	let shown = document;
	for (const tab of collectCenterGroups(document.center).flatMap((group) => group.tabs)) {
		if (gone(tab)) shown = removeTabEverywhere(shown, tab.id);
	}
	for (const area of ["left", "right", "bottom"] as const) {
		for (const group of document[area].groups) {
			if (!groupGone(area, group) && !group.tabs.some(gone)) continue;
			for (const tab of group.tabs) {
				if (gone(tab)) shown = removeTabEverywhere(shown, tab.id);
			}
			shown = withoutEmptyGroup(shown, area, group.id);
		}
	}
	return shown;
}

/** The document for a page that may not run terminals: every terminal tab gone, and a side or bottom group that leaves empty or, at the bottom, is empty (it offers only a new terminal). */
export function withoutTerminals(document: WorkspaceLayoutDocument): WorkspaceLayoutDocument {
	return withoutTabs(
		document,
		(tab) => tab.kind === "terminal",
		(area, group) => area === "bottom" && group.tabs.length === 0,
	);
}

/** The document for a page that may not read what `tools` show: their tabs gone with the groups that leaves empty, and no rail or menu offers them. */
export function withoutTools(
	document: WorkspaceLayoutDocument,
	tools: readonly LayoutToolId[],
): WorkspaceLayoutDocument {
	if (tools.length === 0 && !document.hiddenTools?.length) return document;
	const shown = withoutTabs(document, (tab) => tab.kind === "tool" && tools.includes(tab.tool));
	const gone = (area: LayoutAuxiliaryRegion) =>
		document[area].groups.filter(({ id }) => !shown[area].groups.some((group) => group.id === id));
	return {
		...shown,
		hiddenTools: tools,
		hiddenGroups: { left: gone("left"), right: gone("right"), bottom: gone("bottom") },
	};
}

/** How many groups a region holds against its limit, the ones `withoutTools` hides included. */
export function auxiliaryGroupCount(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
): number {
	return document[region].groups.length + (document.hiddenGroups?.[region].length ?? 0);
}

function withStoredGroups<Region extends LayoutSideRegion | LayoutBottomRegion>(
	shown: Region,
	stored: Region,
	hidden: readonly LayoutToolId[],
): Region {
	const isHidden = (tab: LayoutTab) => tab.kind === "tool" && hidden.includes(tab.tool);
	const holders = stored.groups.filter((group) => group.tabs.some(isHidden));
	if (holders.length === 0) return shown;
	const lost = holders.filter((holder) => !shown.groups.some(({ id }) => id === holder.id));
	const room = lost.length === stored.groups.length ? 1 : 1 - totalWeight(lost);
	const groups = weighted(shown.groups, room).map((group) => {
		const holder = holders.find(({ id }) => id === group.id);
		if (!holder) return group;
		const tabs = [...group.tabs];
		for (const [index, tab] of holder.tabs.entries()) {
			if (isHidden(tab)) tabs.splice(index, 0, tab);
		}
		return { ...group, tabs };
	});
	for (const holder of lost) {
		groups.splice(stored.groups.indexOf(holder), 0, {
			...holder,
			tabs: holder.tabs.filter(isHidden),
		});
	}
	return {
		...shown,
		groups: weighted(groups, 1),
		visible: shown.groups.length > 0 ? shown.visible : stored.visible,
	};
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A document changed on a page `withoutTools`, as it is stored: the hidden tools back where `stored` holds them, and every region the page left as it rendered it is `stored`'s own. */
export function withStoredTools(
	document: WorkspaceLayoutDocument,
	stored: WorkspaceLayoutDocument,
): WorkspaceLayoutDocument {
	const { hiddenTools = [], hiddenGroups: _hiddenGroups, ...shown } = document;
	if (hiddenTools.length === 0) return document;
	const offered = withoutTools(stored, hiddenTools);
	const rendered = [offered, withoutTerminals(offered)];
	const region = <Area extends LayoutAuxiliaryRegion>(area: Area) =>
		rendered.some((base) => sameJson(base[area], shown[area]))
			? stored[area]
			: withStoredGroups(shown[area], stored[area], hiddenTools);
	return { ...shown, left: region("left"), right: region("right"), bottom: region("bottom") };
}

/** The tools a rail or menu may offer to show. */
export function unplacedTools(document: WorkspaceLayoutDocument): readonly LayoutToolId[] {
	return LAYOUT_TOOLS.filter(
		(tool) =>
			!document.hiddenTools?.includes(tool) && findPlacedResource(document, toolTab(tool)) === null,
	);
}

export function unplacedToolsForRegion(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
): readonly LayoutToolId[] {
	return unplacedTools(document).filter(
		(tool) =>
			(document.toolRestoreTargets[tool]?.region ?? LAYOUT_TOOL_DEFAULT_SIDES[tool]) === region,
	);
}

function resolvePlacedResource(
	document: WorkspaceLayoutDocument,
	tab: LayoutTab,
): { placed: LayoutTab | null; conflictingId: boolean } {
	const identity = layoutResourceIdentity(tab);
	const placed = findPlacedResource(document, tab);
	const exact = findLayoutTab(document, tab.id);
	return {
		placed,
		conflictingId: exact !== null && layoutResourceIdentity(exact) !== identity,
	};
}

export function openCenterTab(
	document: WorkspaceLayoutDocument,
	tab: LayoutCenterTab,
	groupId: string,
	intent: "preview" | "keep",
	claimPreview = false,
): LayoutOperationResult {
	const resolved = resolvePlacedResource(document, tab);
	if (resolved.conflictingId) return { reason: t("workbench.layout.tabIdConflict") };
	const previewCompatible = isPreviewCompatibleTabKind(tab.kind);
	const effectiveIntent = intent === "preview" && !previewCompatible ? "keep" : intent;
	const existingTab = resolved.placed;
	const existing = existingTab ? findTabLocation(document, existingTab.id) : null;
	if (existing && existingTab) {
		const replacement: LayoutCenterTab = { ...tab, id: existingTab.id };
		const nextDocument =
			existingTab.id === tab.id &&
			existingTab.kind === replacement.kind &&
			layoutResourceIdentity(existingTab) === layoutResourceIdentity(replacement) &&
			JSON.stringify(existingTab) !== JSON.stringify(replacement)
				? replacePlacedCenterTab(document, existingTab.id, replacement)
				: document;
		return effectiveIntent === "keep" && existing.area === "center"
			? keepPreview(nextDocument, existing.groupId, existingTab.id)
			: { document: nextDocument, focusGroupId: existing.groupId, focusTabId: existingTab.id };
	}
	const target = findCenterGroup(document.center, groupId);
	if (!target) return { reason: t("workbench.layout.destinationGroupMissing") };
	let tabs = target.tabs;
	let previewTabId = target.previewTabId;
	const claimsPreviewSlot = previewCompatible && (effectiveIntent === "preview" || claimPreview);
	if (claimsPreviewSlot && previewTabId) {
		const slot = tabs.findIndex((candidate) => candidate.id === previewTabId);
		if (slot >= 0) tabs = tabs.map((candidate, index) => (index === slot ? tab : candidate));
		else tabs = [...tabs, tab];
	} else {
		tabs = [...tabs, tab];
	}
	if (effectiveIntent === "preview") previewTabId = tab.id;
	else if (previewCompatible && claimPreview) previewTabId = undefined;
	const center = updateCenterGroup(document.center, groupId, (group) =>
		withGroupTabs(group, tabs, previewTabId),
	);
	return { document: { ...document, center }, focusGroupId: groupId, focusTabId: tab.id };
}

export function keepPreview(
	document: WorkspaceLayoutDocument,
	groupId: string,
	tabId: string,
): LayoutOperationResult {
	const group = findCenterGroup(document.center, groupId);
	if (!group || group.previewTabId !== tabId)
		return { document, focusGroupId: groupId, focusTabId: tabId };
	return {
		document: {
			...document,
			center: updateCenterGroup(document.center, groupId, (current) =>
				withGroupTabs(current, current.tabs),
			),
		},
		focusGroupId: groupId,
		focusTabId: tabId,
	};
}

export function closeLayoutTab(
	document: WorkspaceLayoutDocument,
	tabId: string,
): LayoutMutationResult {
	const tab = findLayoutTab(document, tabId);
	const location = findTabLocation(document, tabId);
	if (!tab || !location) return { document };
	if (tab.kind !== "tool" || location.area === "center") {
		return { document: removeTabEverywhere(document, tabId) };
	}
	const group = findAuxiliaryGroup(document, location.area, location.groupId);
	const index = group?.tabs.findIndex((candidate) => candidate.id === tabId) ?? 0;
	return {
		document: {
			...removeTabEverywhere(document, tabId),
			toolRestoreTargets: {
				...document.toolRestoreTargets,
				[tab.tool]: {
					region: location.area,
					groupId: location.groupId,
					index: Math.max(0, index),
				},
			},
		},
	};
}

export function canPlaceLayoutTab(tab: LayoutTab, area: "center" | LayoutAuxiliaryRegion): boolean {
	if (area === "center") return tab.kind !== "tool";
	return tab.kind === "tool" || tab.kind === "terminal";
}

export function separatePanesReason(t: Translator): string {
	return t("workbench.layout.separatePanes");
}

export function describeLayoutGroup(
	t: Translator,
	tabs: readonly LayoutTab[],
	chatFirstPrompts: ChatFirstPrompts = NO_FIRST_PROMPTS,
	limit = 3,
): string {
	if (tabs.length === 0) return t("workbench.layout.emptyGroupSummary");
	const names = tabs.slice(0, limit).map((tab) => layoutTabName(t, tab, chatFirstPrompts));
	const rest = tabs.length - names.length;
	const list = names.join(", ");
	return rest > 0
		? t("workbench.layout.groupSummaryMore", { names: list, rest })
		: t("workbench.layout.groupSummary", { names: list });
}

export function canJoinAuxiliaryGroup(
	group: { tabs: readonly LayoutTab[] },
	tab: LayoutTab,
): boolean {
	if (tab.kind === "tool") return !group.tabs.some((candidate) => candidate.kind === "terminal");
	if (tab.kind === "terminal") return !group.tabs.some((candidate) => candidate.kind === "tool");
	return false;
}

export function moveTabToGroup(
	document: WorkspaceLayoutDocument,
	tab: LayoutTab,
	target: LayoutGroupLocation,
	index?: number,
): LayoutOperationResult {
	const resolved = resolvePlacedResource(document, tab);
	if (resolved.conflictingId) return { reason: t("workbench.layout.tabIdConflict") };
	const movingTab = resolved.placed ?? tab;
	if (!canPlaceLayoutTab(movingTab, target.area))
		return { reason: t("workbench.layout.tabTypeRegion") };
	const source = findTabLocation(document, movingTab.id);
	if (source?.area === target.area && source.groupId === target.groupId) {
		const current =
			target.area === "center"
				? findCenterGroup(document.center, target.groupId)
				: findAuxiliaryGroup(document, target.area, target.groupId);
		if (!current) return { reason: t("workbench.layout.destinationGroupMissing") };
		const tabs = current.tabs.filter((candidate) => candidate.id !== movingTab.id);
		const insertion = Math.max(0, Math.min(index ?? tabs.length, tabs.length));
		tabs.splice(insertion, 0, movingTab);
		if (current.tabs.every((candidate, position) => candidate.id === tabs[position]?.id)) {
			return { reason: t("workbench.layout.tabAlreadyThere") };
		}
		if (target.area === "center") {
			return {
				document: {
					...document,
					center: updateCenterGroup(
						document.center,
						target.groupId,
						(group) => ({ ...group, tabs }) as LayoutCenterGroup,
					),
				},
				focusGroupId: target.groupId,
				focusTabId: movingTab.id,
			};
		}
		return {
			document: {
				...document,
				[target.area]: {
					...document[target.area],
					groups: document[target.area].groups.map((group) =>
						group.id === target.groupId ? { ...group, tabs: tabs as LayoutSideTab[] } : group,
					),
				},
			},
			focusGroupId: target.groupId,
			focusTabId: movingTab.id,
		};
	}
	const without = removeTabEverywhere(document, movingTab.id);
	if (target.area === "center") {
		const group = findCenterGroup(without.center, target.groupId);
		if (!group || movingTab.kind === "tool")
			return { reason: t("workbench.layout.destinationGroupMissing") };
		const insertion = Math.max(0, Math.min(index ?? group.tabs.length, group.tabs.length));
		const tabs = [...group.tabs];
		tabs.splice(insertion, 0, movingTab);
		return {
			document: {
				...without,
				center: updateCenterGroup(without.center, group.id, (current) => ({ ...current, tabs })),
			},
			focusGroupId: group.id,
			focusTabId: movingTab.id,
		};
	}
	const groups = without[target.area].groups;
	const groupIndex = groups.findIndex((group) => group.id === target.groupId);
	if (
		groupIndex < 0 ||
		movingTab.kind === "file" ||
		movingTab.kind === "diff" ||
		movingTab.kind === "changes" ||
		movingTab.kind === "chat" ||
		movingTab.kind === "document" ||
		movingTab.kind === "extension" ||
		movingTab.kind === "resource"
	) {
		return { reason: t("workbench.layout.destinationGroupMissing") };
	}
	const group = groups[groupIndex];
	if (!group) return { reason: t("workbench.layout.destinationGroupMissing") };
	if (!canJoinAuxiliaryGroup(group, movingTab))
		return { reason: separatePanesReason(currentTranslator()) };
	const insertion = Math.max(0, Math.min(index ?? group.tabs.length, group.tabs.length));
	const tabs = [...group.tabs];
	tabs.splice(insertion, 0, movingTab);
	const nextGroups = groups.map((candidate, candidateIndex) =>
		candidateIndex === groupIndex ? { ...candidate, tabs } : candidate,
	);
	return {
		document: {
			...without,
			[target.area]: { ...without[target.area], visible: true, groups: nextGroups },
		},
		focusGroupId: group.id,
		focusTabId: movingTab.id,
	};
}

export function splitCenterGroup(
	document: WorkspaceLayoutDocument,
	groupId: string,
	direction: CenterSplitDirection,
	tab: LayoutCenterTab,
): LayoutOperationResult {
	if (collectCenterGroups(document.center).length >= LAYOUT_LIMITS.maxCenterGroups) {
		return {
			reason: t("workbench.layout.centerGroupLimit", { limit: LAYOUT_LIMITS.maxCenterGroups }),
		};
	}
	const source = findCenterGroup(document.center, groupId);
	if (!source) return { reason: t("workbench.layout.sourceGroupMissing") };
	const resolved = resolvePlacedResource(document, tab);
	if (resolved.conflictingId || !resolved.placed || resolved.placed.kind === "tool") {
		return { reason: t("workbench.layout.splitRequiresResource") };
	}
	const placedTab = resolved.placed;
	const newGroup: LayoutCenterGroup = {
		kind: "group",
		id: createLayoutId("center"),
		tabs: [placedTab],
	};
	const sourceLocation = findTabLocation(document, placedTab.id);
	const cleaned =
		sourceLocation?.area === "center" && sourceLocation.groupId === groupId
			? {
					...document,
					center: updateCenterGroup(document.center, groupId, (group) =>
						withGroupTabs(
							group,
							group.tabs.filter((candidate) => candidate.id !== placedTab.id),
							group.previewTabId === placedTab.id ? undefined : group.previewTabId,
						),
					),
					left: removeTabFromSide(document.left, placedTab.id),
					right: removeTabFromSide(document.right, placedTab.id),
					bottom: removeTabFromBottom(document.bottom, placedTab.id),
				}
			: removeTabEverywhere(document, placedTab.id);
	const current = findCenterGroup(cleaned.center, groupId);
	if (!current) return { reason: t("workbench.layout.sourceGroupMissing") };
	const before = direction === "left" || direction === "up";
	const split: LayoutCenterSplit = {
		kind: "split",
		id: createLayoutId("split"),
		direction: direction === "left" || direction === "right" ? "horizontal" : "vertical",
		weights: [0.5, 0.5],
		children: before ? [newGroup, current] : [current, newGroup],
	};
	return {
		document: {
			...cleaned,
			center: replaceCenterGroup(cleaned.center, groupId, split),
		},
		focusGroupId: newGroup.id,
		focusTabId: placedTab.id,
	};
}

export function canCreateAuxiliaryGroup(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	_tab: LayoutTab,
	maxGroups: number,
	insertAt?: number,
): boolean {
	if (auxiliaryGroupCount(document, region) >= maxGroups) return false;
	return insertAt === undefined || (insertAt >= 0 && insertAt <= document[region].groups.length);
}

export function canCreateSideGroup(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	tab: LayoutTab,
	maxGroups: number,
	insertAt?: number,
): boolean {
	return canCreateAuxiliaryGroup(document, side, tab, maxGroups, insertAt);
}

export function createAuxiliaryGroup(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	tab: LayoutSideTab,
	insertAt: number,
	maxGroups: number,
	groupId: string = createLayoutId(`${region}-group`),
): LayoutOperationResult {
	const resolved = resolvePlacedResource(document, tab);
	if (resolved.conflictingId) return { reason: t("workbench.layout.tabIdConflict") };
	const placedTab = resolved.placed;
	const movingTab = placedTab?.kind === "tool" || placedTab?.kind === "terminal" ? placedTab : tab;
	if (!canCreateAuxiliaryGroup(document, region, movingTab, maxGroups)) {
		return { reason: t("workbench.layout.regionGroupLimit", { count: maxGroups }) };
	}
	if (!canCreateAuxiliaryGroup(document, region, movingTab, maxGroups, insertAt)) {
		return { reason: t("workbench.layout.tabAlreadyThere") };
	}
	const removed = removeTabEverywhere(document, movingTab.id);
	const retained = removed[region].groups;
	const newWeight = 1 / (retained.length + 1);
	const retainedWeight = 1 - newWeight;
	const groups = retained.map((group) => ({
		...group,
		weight: group.weight * retainedWeight,
	}));
	const group: LayoutSideGroup = {
		id: groupId,
		weight: newWeight,
		folded: false,
		tabs: [movingTab],
	};
	groups.splice(Math.max(0, Math.min(insertAt, groups.length)), 0, group);
	return {
		document: { ...removed, [region]: { ...removed[region], visible: true, groups } },
		focusGroupId: group.id,
		focusTabId: movingTab.id,
	};
}

export function createSideGroup(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	tab: LayoutSideTab,
	insertAt: number,
	maxGroups: number,
): LayoutOperationResult {
	return createAuxiliaryGroup(document, side, tab, insertAt, maxGroups);
}

export function setAuxiliaryGroupFolded(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	groupId: string,
	folded: boolean,
): LayoutOperationResult {
	if (!document[region].groups.some((group) => group.id === groupId)) {
		return { reason: t("workbench.layout.auxiliaryGroupMissing") };
	}
	return {
		document: {
			...document,
			[region]: {
				...document[region],
				groups: document[region].groups.map((group) =>
					group.id === groupId ? { ...group, folded } : group,
				),
			},
		},
	};
}

export function setSideGroupFolded(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	groupId: string,
	folded: boolean,
): LayoutOperationResult {
	return setAuxiliaryGroupFolded(document, side, groupId, folded);
}

export function setSideVisibility(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	visible: boolean,
): WorkspaceLayoutDocument {
	const nextVisible = visible && document[side].groups.length > 0;
	if (document[side].visible === nextVisible) return document;
	return { ...document, [side]: { ...document[side], visible: nextVisible } };
}

export function setBottomVisibility(
	document: WorkspaceLayoutDocument,
	visible: boolean,
): WorkspaceLayoutDocument {
	const nextVisible = visible && document.bottom.groups.length > 0;
	if (document.bottom.visible === nextVisible) return document;
	return { ...document, bottom: { ...document.bottom, visible: nextVisible } };
}

const TOOL_RESTORE_ORDER = LAYOUT_TOOLS;

function centerRecoveryFocus(
	document: WorkspaceLayoutDocument,
	attention: LayoutAttention,
): Omit<LayoutMutationResult, "document"> {
	const center =
		findCenterGroup(document.center, attention.lastFocusedCenterGroupId) ??
		findCenterGroup(document.center, primaryCenterGroupId(document));
	const selected =
		center?.tabs.find((tab) => tab.id === readLayoutSelection(attention, center.id)) ??
		center?.tabs[0];
	return {
		...(center ? { focusGroupId: center.id, focusOnlyIfLost: true } : {}),
		...(selected ? { focusTabId: selected.id } : {}),
	};
}

export function hideSide(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	attention: LayoutAttention,
): LayoutMutationResult {
	return {
		document: setSideVisibility(document, side, false),
		...centerRecoveryFocus(document, attention),
	};
}

export function hideBottom(
	document: WorkspaceLayoutDocument,
	attention: LayoutAttention,
): LayoutMutationResult {
	return {
		document: setBottomVisibility(document, false),
		...centerRecoveryFocus(document, attention),
	};
}

const AUXILIARY_REGIONS: readonly LayoutAuxiliaryRegion[] = ["left", "right", "bottom"];

interface AuxiliaryRegionShape {
	readonly visible: boolean;
	readonly groups: readonly { readonly folded: boolean }[];
}

type AuxiliaryRegionsShape = Readonly<Record<LayoutAuxiliaryRegion, AuxiliaryRegionShape>>;

export function isAuxiliaryRegionShown(region: AuxiliaryRegionShape): boolean {
	return region.visible && region.groups.some((group) => !group.folded);
}

export function shownAuxiliaryRegions(layout: AuxiliaryRegionsShape): LayoutAuxiliaryRegion[] {
	return AUXILIARY_REGIONS.filter((region) => isAuxiliaryRegionShown(layout[region]));
}

const NO_PANELS: readonly LayoutAuxiliaryRegion[] = [];

export function keptPanelsToRestore(
	remembered: readonly LayoutAuxiliaryRegion[],
	frame: AuxiliaryRegionsShape,
): readonly LayoutAuxiliaryRegion[] {
	return remembered.length > 0 && shownAuxiliaryRegions(frame).length > 0 ? NO_PANELS : remembered;
}

export interface AuxiliaryPanelsResult extends LayoutMutationResult {
	panelsToRestore: readonly LayoutAuxiliaryRegion[];
	select: readonly { location: LayoutGroupLocation; tabId: string }[];
}

export function hideAuxiliaryPanels(
	document: WorkspaceLayoutDocument,
	attention: LayoutAttention,
	remembered: readonly LayoutAuxiliaryRegion[],
): AuxiliaryPanelsResult | null {
	const shown = shownAuxiliaryRegions(document);
	if (shown.length === 0) return null;
	const hidden = shown.reduce(
		(next, region) =>
			region === "bottom"
				? setBottomVisibility(next, false)
				: setSideVisibility(next, region, false),
		document,
	);
	return {
		document: hidden,
		...centerRecoveryFocus(document, attention),
		panelsToRestore: AUXILIARY_REGIONS.filter(
			(region) => shown.includes(region) || remembered.includes(region),
		),
		select: [],
	};
}

export function toggleAuxiliaryPanels(
	document: WorkspaceLayoutDocument,
	attention: LayoutAttention,
	remembered: readonly LayoutAuxiliaryRegion[],
	maxSideGroups: number,
	maxBottomGroups: number,
): AuxiliaryPanelsResult | null {
	const hidden = hideAuxiliaryPanels(document, attention, remembered);
	if (hidden) return hidden;
	const restore: readonly LayoutAuxiliaryRegion[] =
		remembered.length > 0 ? remembered : ["left", "right"];
	let next = document;
	const select: { location: LayoutGroupLocation; tabId: string }[] = [];
	for (const region of AUXILIARY_REGIONS) {
		if (!restore.includes(region)) continue;
		const shown =
			region === "bottom"
				? showBottom(next, maxSideGroups, maxBottomGroups, attention)
				: showSide(next, region, maxSideGroups, attention);
		if (isLayoutUnavailable(shown)) continue;
		next = shown.document;
		const location = shown.focusTabId ? findTabLocation(next, shown.focusTabId) : null;
		if (location && shown.focusTabId) select.push({ location, tabId: shown.focusTabId });
	}
	return next === document ? null : { document: next, panelsToRestore: NO_PANELS, select };
}

export function canShowSide(document: WorkspaceLayoutDocument, side: LayoutSide): boolean {
	return document[side].groups.length > 0 || unplacedToolsForRegion(document, side).length > 0;
}

function focusUnfoldedGroup(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	group: LayoutSideGroup,
	attention?: LayoutAttention,
): LayoutOperationResult {
	const result = group.folded
		? setAuxiliaryGroupFolded(document, region, group.id, false)
		: { document };
	if (isLayoutUnavailable(result)) return result;
	const selectedId = attention ? readLayoutSelection(attention, group.id) : undefined;
	const tab = group.tabs.find((candidate) => candidate.id === selectedId) ?? group.tabs[0];
	return { ...result, focusGroupId: group.id, ...(tab ? { focusTabId: tab.id } : {}) };
}

export function showBottom(
	document: WorkspaceLayoutDocument,
	maxSideGroups: number,
	maxBottomGroups: number,
	attention?: LayoutAttention,
): LayoutOperationResult {
	const closed = unplacedTools(document);
	const populated = document.bottom.groups.some((group) => group.tabs.length > 0);
	if (populated) {
		const shown = setBottomVisibility(document, true);
		const preferredId = attention?.lastFocusedSideGroupId.bottom;
		const group =
			shown.bottom.groups.find((candidate) => candidate.id === preferredId) ??
			shown.bottom.groups.find((candidate) => candidate.tabs.length > 0) ??
			shown.bottom.groups[0];
		if (!group) return { document: shown };
		return focusUnfoldedGroup(shown, "bottom", group, attention);
	}
	const tool = TOOL_RESTORE_ORDER.find(
		(candidate) =>
			document.toolRestoreTargets[candidate]?.region === "bottom" && closed.includes(candidate),
	);
	if (tool) return revealTool(document, tool, maxSideGroups, maxBottomGroups);
	if (document.bottom.groups.length > 0) {
		const shown = setBottomVisibility(document, true);
		const preferredId = attention?.lastFocusedSideGroupId.bottom;
		const group =
			shown.bottom.groups.find((candidate) => candidate.id === preferredId) ??
			shown.bottom.groups[0];
		return group ? focusUnfoldedGroup(shown, "bottom", group, attention) : { document: shown };
	}
	const group: LayoutSideGroup = {
		id: createLayoutId("bottom-group"),
		weight: 1,
		folded: false,
		tabs: [],
	};
	return {
		document: {
			...document,
			bottom: { ...document.bottom, visible: true, groups: [group] },
		},
		focusGroupId: group.id,
	};
}

export function showSide(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	maxSideGroups: number,
	attention?: LayoutAttention,
): LayoutOperationResult {
	const closed = unplacedTools(document);
	if (document[side].groups.length > 0) {
		const shown = setSideVisibility(document, side, true);
		const preferredId = attention?.lastFocusedSideGroupId[side];
		const group =
			shown[side].groups.find((candidate) => candidate.id === preferredId) ?? shown[side].groups[0];
		if (!group) return { document: shown };
		const selectedId = attention ? readLayoutSelection(attention, group.id) : undefined;
		const tab = group.tabs.find((candidate) => candidate.id === selectedId) ?? group.tabs[0];
		if (!tab) {
			const restore =
				TOOL_RESTORE_ORDER.find(
					(candidate) =>
						document.toolRestoreTargets[candidate]?.region === side && closed.includes(candidate),
				) ??
				TOOL_RESTORE_ORDER.find(
					(candidate) =>
						LAYOUT_TOOL_DEFAULT_SIDES[candidate] === side && closed.includes(candidate),
				);
			if (restore) return revealTool(shown, restore, maxSideGroups);
		}
		return focusUnfoldedGroup(shown, side, group, attention);
	}
	const tool =
		TOOL_RESTORE_ORDER.find(
			(candidate) =>
				document.toolRestoreTargets[candidate]?.region === side && closed.includes(candidate),
		) ??
		TOOL_RESTORE_ORDER.find(
			(candidate) => LAYOUT_TOOL_DEFAULT_SIDES[candidate] === side && closed.includes(candidate),
		);
	return tool ? revealTool(document, tool, maxSideGroups) : { document };
}

export function revealPlacedTab(
	document: WorkspaceLayoutDocument,
	tabId: string,
): LayoutMutationResult | null {
	const location = findTabLocation(document, tabId);
	if (!location) return null;
	if (location.area === "center") {
		return { document, focusGroupId: location.groupId, focusTabId: tabId };
	}
	const region = document[location.area];
	const group = region.groups.find((candidate) => candidate.id === location.groupId);
	const changed = !region.visible || group?.folded === true;
	return {
		document: changed
			? {
					...document,
					[location.area]: {
						...region,
						visible: true,
						groups: region.groups.map((candidate) =>
							candidate.id === location.groupId ? { ...candidate, folded: false } : candidate,
						),
					},
				}
			: document,
		focusGroupId: location.groupId,
		focusTabId: tabId,
	};
}

export function revealTool(
	document: WorkspaceLayoutDocument,
	tool: LayoutToolId,
	maxSideGroups: number,
	maxBottomGroups = 3,
): LayoutOperationResult {
	const requestedTab = withAvailablePlacementId(document, toolTab(tool));
	const placedTab = resolvePlacedResource(document, requestedTab).placed;
	const existing = placedTab ? findTabLocation(document, placedTab.id) : null;
	if (placedTab && existing && existing.area !== "center") {
		return revealPlacedTab(document, placedTab.id) ?? { document };
	}
	const restore = document.toolRestoreTargets[tool];
	const region: LayoutAuxiliaryRegion = restore?.region ?? LAYOUT_TOOL_DEFAULT_SIDES[tool];
	const groups = document[region].groups;
	const restoreGroup = restore?.groupId
		? groups.find((group) => group.id === restore.groupId)
		: undefined;
	const maxGroups = region === "bottom" ? maxBottomGroups : maxSideGroups;
	if (restoreGroup && !canJoinAuxiliaryGroup(restoreGroup, requestedTab)) {
		const beside = createAuxiliaryGroup(
			document,
			region,
			requestedTab,
			groups.indexOf(restoreGroup) + 1,
			maxGroups,
		);
		if (!isLayoutUnavailable(beside)) return beside;
	} else if (restoreGroup) {
		const tabs = [...restoreGroup.tabs];
		tabs.splice(Math.max(0, Math.min(restore?.index ?? tabs.length, tabs.length)), 0, requestedTab);
		return {
			document: {
				...document,
				[region]: {
					...document[region],
					visible: true,
					groups: groups.map((group) =>
						group.id === restoreGroup.id ? { ...group, folded: false, tabs } : group,
					),
				},
			},
			focusGroupId: restoreGroup.id,
			focusTabId: requestedTab.id,
		};
	}
	if (auxiliaryGroupCount(document, region) >= maxGroups) {
		const joinable = (candidate: LayoutSideGroup) => canJoinAuxiliaryGroup(candidate, requestedTab);
		const group = groups.find(joinable);
		const hidden = group ? undefined : document.hiddenGroups?.[region].find(joinable);
		if (hidden) {
			return createAuxiliaryGroup(
				document,
				region,
				requestedTab,
				groups.length,
				Number.POSITIVE_INFINITY,
				hidden.id,
			);
		}
		if (!group) return { reason: t("workbench.layout.noAuxiliaryGroup") };
		return moveTabToGroup(
			{
				...document,
				[region]: {
					...document[region],
					visible: true,
					groups: groups.map((candidate) =>
						candidate.id === group.id ? { ...candidate, folded: false } : candidate,
					),
				},
			},
			requestedTab,
			{ area: region, groupId: group.id },
		);
	}
	return createAuxiliaryGroup(document, region, requestedTab, groups.length, maxGroups);
}

export function resizeSideRegion(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	width: number,
): WorkspaceLayoutDocument {
	const opposite = side === "left" ? "right" : "left";
	const available = Math.max(Number.MIN_VALUE, 1 - document[opposite].width);
	const gap = Math.min(1e-6, available / 2);
	const upper = Math.max(Number.MIN_VALUE, Math.min(0.7, available - gap));
	const lower = Math.min(0.08, upper);
	const requested = Number.isFinite(width) ? width : document[side].width;
	const normalized = Math.max(lower, Math.min(upper, requested));
	if (Math.abs(normalized - document[side].width) < 1e-9) return document;
	return { ...document, [side]: { ...document[side], width: normalized } };
}

export function resizeBottomRegion(
	document: WorkspaceLayoutDocument,
	height: number,
): WorkspaceLayoutDocument {
	const requested = Number.isFinite(height) ? height : document.bottom.height;
	const normalized = Math.max(Number.MIN_VALUE, Math.min(LAYOUT_LIMITS.maxBottomHeight, requested));
	if (Math.abs(normalized - document.bottom.height) < 1e-9) return document;
	return { ...document, bottom: { ...document.bottom, height: normalized } };
}

export function setBottomAlignment(
	document: WorkspaceLayoutDocument,
	alignment: LayoutBottomAlignment,
): WorkspaceLayoutDocument {
	if (document.bottom.alignment === alignment) return document;
	return { ...document, bottom: { ...document.bottom, alignment } };
}

export function resizeAuxiliaryGroups(
	document: WorkspaceLayoutDocument,
	region: LayoutAuxiliaryRegion,
	weights: readonly number[],
): WorkspaceLayoutDocument {
	const groups = document[region].groups;
	if (weights.length !== groups.length) return document;
	const expanded = groups.flatMap((group, index) => (group.folded ? [] : [index]));
	if (expanded.length === 0) return document;
	const foldedWeight = groups.reduce((sum, group) => sum + (group.folded ? group.weight : 0), 0);
	const availableWeight = Math.max(Number.EPSILON, 1 - foldedWeight);
	const expandedTotal = expanded.reduce((sum, index) => {
		const weight = weights[index];
		return sum + (weight !== undefined && Number.isFinite(weight) && weight > 0 ? weight : 1);
	}, 0);
	const useEqualWeights = !Number.isFinite(expandedTotal) || expandedTotal <= 0;
	const nextGroups = groups.map((group, index) => {
		if (group.folded) return group;
		const weight = weights[index];
		const positive = weight !== undefined && Number.isFinite(weight) && weight > 0 ? weight : 1;
		const nextWeight =
			(useEqualWeights ? 1 / expanded.length : positive / expandedTotal) * availableWeight;
		return Math.abs(nextWeight - group.weight) < 1e-9 ? group : { ...group, weight: nextWeight };
	});
	if (nextGroups.every((group, index) => group === groups[index])) return document;
	return {
		...document,
		[region]: {
			...document[region],
			groups: nextGroups,
		},
	};
}

export function resizeSideGroups(
	document: WorkspaceLayoutDocument,
	side: LayoutSide,
	weights: readonly number[],
): WorkspaceLayoutDocument {
	return resizeAuxiliaryGroups(document, side, weights);
}

export function closePlacedResource(
	document: WorkspaceLayoutDocument,
	tab: LayoutTab,
): LayoutMutationResult {
	const placed = findPlacedResource(document, tab);
	return placed ? closeLayoutTab(document, placed.id) : { document };
}

export function layoutTabSessionId(tab: LayoutTab): string | null {
	if (tab.kind === "chat" || tab.kind === "resource") return tab.sessionId;
	return tab.kind === "document" && tab.documentKind === "todo-plan" ? tab.sourceId : null;
}

export function removeSessionLayoutTabs(
	document: WorkspaceLayoutDocument,
	sessionId: string,
): WorkspaceLayoutDocument {
	const ids = collectAllGroups(document)
		.flatMap((group) => group.tabs)
		.filter((tab) => layoutTabSessionId(tab) === sessionId)
		.map((tab) => tab.id);
	return ids.reduce(removeTabEverywhere, document);
}

export function resizeCenterSplit(
	document: WorkspaceLayoutDocument,
	splitId: string,
	weights: [number, number],
): WorkspaceLayoutDocument {
	const normalized = normalizeWeights(weights);
	const visit = (node: LayoutCenterNode): LayoutCenterNode => {
		if (node.kind === "group") return node;
		const first = visit(node.children[0]);
		const second = visit(node.children[1]);
		const nextWeights =
			node.id === splitId &&
			(Math.abs(node.weights[0] - normalized[0]) >= 1e-9 ||
				Math.abs(node.weights[1] - normalized[1]) >= 1e-9)
				? normalized
				: node.weights;
		if (first === node.children[0] && second === node.children[1] && nextWeights === node.weights) {
			return node;
		}
		return { ...node, weights: nextWeights, children: [first, second] };
	};
	const center = visit(document.center);
	return center === document.center ? document : { ...document, center };
}

export function reconcileAttention(
	document: WorkspaceLayoutDocument,
	previous: LayoutAttention | undefined,
	previousDocument?: WorkspaceLayoutDocument,
): LayoutAttention {
	const groups = collectAllGroups(document);
	const oldGroups = previousDocument ? collectAllGroups(previousDocument) : [];
	const centerGroups = groups.filter((group) => group.location.area === "center");
	const selectedByGroup = nullProto<Record<string, string>>();
	for (const group of groups) {
		const previousId = previous ? readLayoutSelection(previous, group.location.groupId) : undefined;
		const exact = group.tabs.find((tab) => tab.id === previousId);
		const oldGroup = oldGroups.find(
			(candidate) => candidate.location.groupId === group.location.groupId,
		);
		const oldIndex = oldGroup?.tabs.findIndex((tab) => tab.id === previousId) ?? -1;
		const previousTab = oldIndex >= 0 ? oldGroup?.tabs[oldIndex] : undefined;
		const sameResource = previousTab
			? group.tabs.find(
					(tab) => layoutResourceIdentity(tab) === layoutResourceIdentity(previousTab),
				)
			: undefined;
		const nearest =
			oldIndex >= 0 ? group.tabs[Math.min(oldIndex, group.tabs.length - 1)] : undefined;
		const selected = exact ?? sameResource ?? nearest ?? group.tabs[0];
		if (selected) selectedByGroup[group.location.groupId] = selected.id;
	}
	const previousCenter = previous?.lastFocusedCenterGroupId;
	const oldCenterGroups = oldGroups.filter((group) => group.location.area === "center");
	const oldCenterIndex = oldCenterGroups.findIndex(
		(group) => group.location.groupId === previousCenter,
	);
	const center =
		centerGroups.find((group) => group.location.groupId === previousCenter) ??
		(oldCenterIndex >= 0
			? centerGroups[Math.min(oldCenterIndex, centerGroups.length - 1)]
			: centerGroups[0]);
	const lastFocusedSideGroupId = nullProto<Partial<Record<LayoutAuxiliaryRegion, string>>>();
	for (const region of ["left", "right", "bottom"] as const) {
		const auxiliaryGroups = groups.filter((group) => group.location.area === region);
		const previousGroup = previous?.lastFocusedSideGroupId[region];
		const oldAuxiliaryGroups = oldGroups.filter((group) => group.location.area === region);
		const oldGroupIndex = oldAuxiliaryGroups.findIndex(
			(group) => group.location.groupId === previousGroup,
		);
		const group =
			auxiliaryGroups.find((candidate) => candidate.location.groupId === previousGroup) ??
			(oldGroupIndex >= 0
				? auxiliaryGroups[Math.min(oldGroupIndex, auxiliaryGroups.length - 1)]
				: auxiliaryGroups[0]);
		if (group) lastFocusedSideGroupId[region] = group.location.groupId;
	}
	const navigationClockByGroup = nullProto<Record<string, number>>(
		Object.fromEntries(
			centerGroups.map((group) => [
				group.location.groupId,
				previous ? (readLayoutNavigationClock(previous, group.location.groupId) ?? 0) : 0,
			]),
		),
	);
	return {
		selectedByGroup,
		lastFocusedCenterGroupId: center?.location.groupId ?? primaryCenterGroupId(document),
		lastFocusedSideGroupId,
		navigationClockByGroup,
	};
}

export function adoptToolSelections(
	attention: LayoutAttention,
	document: WorkspaceLayoutDocument,
	source: LayoutAttention,
	sourceDocument: WorkspaceLayoutDocument,
	groupIds?: ReadonlySet<string>,
): LayoutAttention {
	let selectedByGroup: Record<string, string> | undefined;
	const sourceGroups = collectAllGroups(sourceDocument);
	for (const group of collectAllGroups(document)) {
		const groupId = group.location.groupId;
		if (groupIds && !groupIds.has(groupId)) continue;
		const sourceId = readLayoutSelection(source, groupId);
		if (sourceId === undefined) continue;
		const sourceGroup = sourceGroups.find((candidate) => candidate.location.groupId === groupId);
		const sourceTab = sourceGroup?.tabs.find((tab) => tab.id === sourceId);
		if (sourceTab?.kind !== "tool") continue;
		if (!group.tabs.some((tab) => tab.id === sourceId)) continue;
		const currentId = readLayoutSelection(attention, groupId);
		const current = group.tabs.find((tab) => tab.id === currentId);
		if (current && current.kind !== "tool") continue;
		if (currentId === sourceId) continue;
		const nextSelectedByGroup =
			selectedByGroup ?? nullProto<Record<string, string>>(attention.selectedByGroup);
		nextSelectedByGroup[groupId] = sourceId;
		selectedByGroup = nextSelectedByGroup;
	}
	return selectedByGroup ? { ...attention, selectedByGroup } : attention;
}

export function changedToolSelections(
	previous: LayoutAttention | undefined,
	next: LayoutAttention,
	document: WorkspaceLayoutDocument,
): Set<string> {
	const changed = new Set<string>();
	for (const group of collectAllGroups(document)) {
		const groupId = group.location.groupId;
		const nextId = readLayoutSelection(next, groupId);
		if (previous && nextId === readLayoutSelection(previous, groupId)) continue;
		if (group.tabs.some((tab) => tab.id === nextId && tab.kind === "tool")) {
			changed.add(groupId);
		}
	}
	return changed;
}

export function selectTab(
	attention: LayoutAttention,
	location: LayoutGroupLocation,
	tabId: string,
	countNavigation = true,
	forceNavigation = false,
): LayoutAttention {
	const alreadySelected = readLayoutSelection(attention, location.groupId) === tabId;
	const alreadyFocused =
		location.area === "center"
			? attention.lastFocusedCenterGroupId === location.groupId
			: attention.lastFocusedSideGroupId[location.area] === location.groupId;
	if (
		alreadySelected &&
		alreadyFocused &&
		!(forceNavigation && countNavigation && location.area === "center")
	) {
		return attention;
	}
	let lastFocusedSideGroupId = attention.lastFocusedSideGroupId;
	if (location.area !== "center") {
		lastFocusedSideGroupId = nullProto<LayoutAttention["lastFocusedSideGroupId"]>(
			attention.lastFocusedSideGroupId,
		);
		lastFocusedSideGroupId[location.area] = location.groupId;
	}
	return {
		...attention,
		selectedByGroup: nullProto<Record<string, string>>(attention.selectedByGroup, {
			[location.groupId]: tabId,
		}),
		lastFocusedCenterGroupId:
			location.area === "center" ? location.groupId : attention.lastFocusedCenterGroupId,
		lastFocusedSideGroupId,
		navigationClockByGroup:
			location.area === "center" && countNavigation
				? nullProto<Record<string, number>>(attention.navigationClockByGroup, {
						[location.groupId]: (readLayoutNavigationClock(attention, location.groupId) ?? 0) + 1,
					})
				: attention.navigationClockByGroup,
	};
}

export function validateLayoutDocument(
	document: WorkspaceLayoutDocument,
	maxSideGroups: number,
	maxBottomGroups = 3,
): string[] {
	const errors: string[] = [];
	if (document.version !== 2) errors.push("Unsupported layout version.");
	const groupIds = new Set<string>();
	const tabIds = new Set<string>();
	const resourceKeys = new Set<string>();
	const toolIds = new Set<LayoutToolId>();
	let tabCount = 0;
	const trackTab = (tab: LayoutTab, area: "center" | LayoutAuxiliaryRegion): void => {
		tabCount += 1;
		if (!canPlaceLayoutTab(tab, area)) errors.push(`Illegal ${area} tab: ${tab.id}`);
		if (tabIds.has(tab.id)) errors.push(`Duplicate tab placement: ${tab.id}`);
		tabIds.add(tab.id);
		const key = layoutResourceIdentity(tab);
		if (resourceKeys.has(key)) errors.push(`Duplicate canonical resource: ${tab.kind}`);
		resourceKeys.add(key);
		if (tab.kind === "tool") {
			if (toolIds.has(tab.tool)) errors.push(`Duplicate singleton tool: ${tab.tool}`);
			toolIds.add(tab.tool);
		}
	};
	const visit = (node: LayoutCenterNode, depth: number): void => {
		if (depth > LAYOUT_LIMITS.maxDepth) errors.push("Center split tree is too deep.");
		if (groupIds.has(node.id)) errors.push(`Duplicate layout node id: ${node.id}`);
		groupIds.add(node.id);
		if (node.kind === "split") {
			if (
				node.weights.some((weight) => !Number.isFinite(weight) || weight <= 0) ||
				Math.abs(node.weights[0] + node.weights[1] - 1) > 1e-6
			) {
				errors.push(`Invalid split weights: ${node.id}`);
			}
			visit(node.children[0], depth + 1);
			visit(node.children[1], depth + 1);
			return;
		}
		for (const tab of node.tabs) trackTab(tab, "center");
		if (node.previewTabId) {
			const preview = node.tabs.find((tab) => tab.id === node.previewTabId);
			if (!preview || !isPreviewCompatibleTabKind(preview.kind)) {
				errors.push(`Invalid preview resource: ${node.previewTabId}`);
			}
		}
	};
	visit(document.center, 1);
	const centerGroups = collectCenterGroups(document.center);
	if (centerGroups.length > LAYOUT_LIMITS.maxCenterGroups) errors.push("Too many center groups.");
	for (const side of ["left", "right"] as const) {
		const region = document[side];
		if (!Number.isFinite(region.width) || region.width <= 0 || region.width >= 1) {
			errors.push(`Invalid ${side} width.`);
		}
		if (region.groups.length > maxSideGroups) errors.push(`Too many ${side} groups.`);
		if (region.groups.length > LAYOUT_LIMITS.maxSideGroupsSafety) {
			errors.push(`Unsafe ${side} group count.`);
		}
		if (region.visible && region.groups.length === 0) errors.push(`Visible ${side} side is empty.`);
		const weightTotal = region.groups.reduce((sum, group) => sum + group.weight, 0);
		if (region.groups.length > 0 && Math.abs(weightTotal - 1) > 1e-6) {
			errors.push(`Invalid normalized ${side} group weights.`);
		}
		for (const group of region.groups) {
			if (groupIds.has(group.id)) errors.push(`Duplicate group id: ${group.id}`);
			groupIds.add(group.id);
			if (!Number.isFinite(group.weight) || group.weight <= 0)
				errors.push(`Invalid group weight: ${group.id}`);
			for (const tab of group.tabs) trackTab(tab, side);
		}
	}
	const bottom = document.bottom;
	if (
		!Number.isFinite(bottom.height) ||
		bottom.height <= 0 ||
		bottom.height > LAYOUT_LIMITS.maxBottomHeight
	) {
		errors.push("Invalid bottom height.");
	}
	if (
		bottom.alignment !== "center" &&
		bottom.alignment !== "center-left" &&
		bottom.alignment !== "center-right" &&
		bottom.alignment !== "full"
	) {
		errors.push("Invalid bottom alignment.");
	}
	if (bottom.visible && bottom.groups.length === 0) {
		errors.push("Visible bottom region requires a group.");
	}
	if (bottom.groups.length > maxBottomGroups) errors.push("Too many bottom groups.");
	if (bottom.groups.length > LAYOUT_LIMITS.maxSideGroupsSafety) {
		errors.push("Unsafe bottom group count.");
	}
	const bottomWeightTotal = bottom.groups.reduce((sum, group) => sum + group.weight, 0);
	if (bottom.groups.length > 0 && Math.abs(bottomWeightTotal - 1) > 1e-6) {
		errors.push("Invalid normalized bottom group weights.");
	}
	for (const group of bottom.groups) {
		if (groupIds.has(group.id)) errors.push(`Duplicate group id: ${group.id}`);
		groupIds.add(group.id);
		if (!Number.isFinite(group.weight) || group.weight <= 0) {
			errors.push(`Invalid group weight: ${group.id}`);
		}
		for (const tab of group.tabs) trackTab(tab, "bottom");
	}
	if (document.left.width + document.right.width >= 1) {
		errors.push("Side widths leave no center region.");
	}
	if (tabCount > LAYOUT_LIMITS.maxTabs) errors.push("Too many layout tabs.");
	return errors;
}
