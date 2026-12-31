import {
	type BackgroundCommandSummary,
	resourceParentId,
	type SubagentResourceSummary,
} from "@thinkrail/contracts";
import {
	batchGroups,
	isLiveState,
	type Resource,
	type ResourceOpenTarget,
	type ResourceState,
	type RosterResource,
	resourceId,
	resourceOpenTarget,
	resourceState,
	sortLive,
	sortSettled,
	toResources,
} from "./resourceRow";
import { type SectionChoice, sectionOpen } from "./SectionHeader";

export interface TreeNode {
	resource: RosterResource;
	id: string;
	level: number;
	parent: TreeNode | null;
	children: TreeNode[];
	live: boolean;
}

export interface TreeRow {
	node: TreeNode;
	posinset: number;
	setsize: number;
	expanded?: boolean | undefined;
	hidden: number;
	worst: ResourceState | null;
	guides: { depth: number; continues: boolean }[];
	last: boolean;
}

export type NodeChoices = Readonly<Record<string, SectionChoice>>;

const ROLLUP: readonly (ResourceState | "live")[] = [
	"needs-you",
	"failed",
	"live",
	"interrupted",
	"stopped",
];

function ordered(nodes: TreeNode[]): TreeNode[] {
	const byResource = new Map(nodes.map((node) => [node.resource, node]));
	const pick = (resources: RosterResource[]) =>
		resources.flatMap((resource) => byResource.get(resource) ?? []);
	return [
		...pick(sortLive(nodes.filter((node) => node.live).map((node) => node.resource))),
		...pick(sortSettled(nodes.filter((node) => !node.live).map((node) => node.resource))),
	];
}

function treeParentId(resource: RosterResource): string | undefined {
	if (resource.kind === "batch") return undefined;
	const batch = resource.kind === "subagent" ? resource.summary.batch : undefined;
	return batch ? `batch:${batch.id}` : resourceParentId(resource);
}

/**
 * Nests subagents and the commands they started under their parent, and a batch's members under a row
 * of its own; a record whose parent is not held sits at level 1.
 */
export function buildDelegationTree(resources: readonly Resource[]): TreeNode[] {
	const groups = batchGroups(
		resources.flatMap((resource) => (resource.kind === "subagent" ? [resource.summary] : [])),
	).map((summary): RosterResource => ({ kind: "batch", summary }));
	const nodes = [...groups, ...resources].map(
		(resource): TreeNode => ({
			resource,
			id: resourceId(resource),
			level: 1,
			parent: null,
			children: [],
			live: isLiveState(resourceState(resource)),
		}),
	);
	const subagents = new Map(
		nodes.filter((node) => node.resource.kind !== "command").map((node) => [node.id, node]),
	);
	const parentOf = (node: TreeNode): TreeNode | null => {
		const parentId = treeParentId(node.resource);
		const parent = parentId === undefined ? undefined : subagents.get(parentId);
		if (!parent) return null;
		const seen = new Set<TreeNode>([node]);
		for (let up: TreeNode | undefined = parent; up; ) {
			if (seen.has(up)) return null;
			seen.add(up);
			const next = treeParentId(up.resource);
			up = next === undefined ? undefined : subagents.get(next);
		}
		return parent;
	};
	for (const node of nodes) {
		node.parent = parentOf(node);
		node.parent?.children.push(node);
	}
	const settle = (node: TreeNode, level: number): boolean => {
		node.level = level;
		for (const child of node.children) if (settle(child, level + 1)) node.live = true;
		node.children = ordered(node.children);
		return node.live;
	};
	const roots = nodes.filter((node) => node.parent === null);
	for (const root of roots) settle(root, 1);
	return ordered(roots);
}

export function descendants(node: TreeNode): TreeNode[] {
	return node.children.flatMap((child) => [child, ...descendants(child)]);
}

export function liveDescendants(node: TreeNode): { subagents: number; commands: number } {
	let subagents = 0;
	let commands = 0;
	for (const child of descendants(node)) {
		if (!isLiveState(resourceState(child.resource))) continue;
		if (child.resource.kind === "subagent") subagents++;
		else if (child.resource.kind === "command") commands++;
	}
	return { subagents, commands };
}

function worstOf(nodes: readonly TreeNode[]): ResourceState | null {
	const states = nodes.map((node) => resourceState(node.resource));
	const rank = (state: ResourceState) =>
		ROLLUP.indexOf(state !== "needs-you" && isLiveState(state) ? "live" : state);
	const ranked = states.filter((state) => rank(state) >= 0);
	if (ranked.length === 0) return null;
	return ranked.reduce((worst, state) => (rank(state) < rank(worst) ? state : worst));
}

function guidesOf(node: TreeNode): TreeRow["guides"] {
	const guides: TreeRow["guides"] = [];
	for (let up = node.parent; up?.parent; up = up.parent)
		guides.unshift({ depth: up.level, continues: !isLast(up) });
	return guides;
}

function isLast(node: TreeNode): boolean {
	const siblings = node.parent?.children;
	return !siblings || siblings.at(-1) === node;
}

function rowOf(node: TreeNode, siblings: readonly TreeNode[]): TreeRow {
	return {
		node,
		posinset: siblings.indexOf(node) + 1,
		setsize: siblings.length,
		hidden: 0,
		worst: null,
		guides: guidesOf(node),
		last: isLast(node),
	};
}

export function pinnedRows(
	nodes: readonly TreeNode[],
	siblings: readonly TreeNode[],
	pinned: ReadonlySet<string | null>,
): TreeRow[] {
	return nodes.flatMap((node) => [
		...(pinned.has(node.id) ? [rowOf(node, node.parent?.children ?? siblings)] : []),
		...pinnedRows(node.children, siblings, pinned),
	]);
}

export function treeRows(
	nodes: readonly TreeNode[],
	siblings: readonly TreeNode[],
	isOpen: (node: TreeNode) => boolean,
	pinned: ReadonlySet<string | null>,
): TreeRow[] {
	return nodes.flatMap((node) => {
		const row = rowOf(node, siblings);
		if (node.children.length === 0) return [row];
		if (isOpen(node))
			return [
				{ ...row, expanded: true },
				...treeRows(node.children, node.children, isOpen, pinned),
			];
		const kept = pinnedRows(node.children, node.children, pinned);
		const shown = new Set(kept.map((kept) => kept.node));
		const hidden = descendants(node).filter((child) => !shown.has(child));
		return [{ ...row, expanded: false, hidden: hidden.length, worst: worstOf(hidden) }, ...kept];
	});
}

/** Each parent node's default openness — open while its subtree runs — for `pruneNodeChoices`. */
export function rosterNodeDefaults({
	subagents,
	finishedSubagents,
	childCommands,
}: {
	subagents: readonly SubagentResourceSummary[];
	finishedSubagents: readonly SubagentResourceSummary[];
	childCommands: readonly BackgroundCommandSummary[];
}): Record<string, boolean> {
	const defaults: Record<string, boolean> = {};
	const visit = (node: TreeNode) => {
		if (node.children.length === 0) return;
		defaults[node.id] = node.live;
		node.children.forEach(visit);
	};
	buildDelegationTree(toResources(childCommands, [...subagents, ...finishedSubagents])).forEach(
		visit,
	);
	return defaults;
}

export function treeKeyMove(
	key: string,
	rows: readonly TreeRow[],
	index: number,
	onItem: boolean,
): { row: TreeRow; toggle?: boolean } | undefined {
	const at = (row: TreeRow | undefined) => (row ? { row } : undefined);
	const current = rows[index];
	switch (key) {
		case "ArrowDown":
			return at(index === -1 ? rows[0] : rows[index + 1]);
		case "ArrowUp":
			return at(index === -1 ? rows[0] : rows[index - 1]);
		case "Home":
			return onItem ? at(rows[0]) : undefined;
		case "End":
			return onItem ? at(rows.at(-1)) : undefined;
		case "ArrowRight": {
			if (!onItem || current?.expanded === undefined) return undefined;
			if (!current.expanded) return { row: current, toggle: true };
			const next = rows[index + 1];
			return { row: next?.node.parent === current.node ? next : current };
		}
		case "ArrowLeft": {
			if (!onItem || !current) return undefined;
			if (current.expanded) return { row: current, toggle: false };
			const parent = ancestorRow(rows, current.node.parent);
			return { row: parent ?? current };
		}
		default:
			return undefined;
	}
}

function ancestorRow(rows: readonly TreeRow[], node: TreeNode | null): TreeRow | undefined {
	if (!node) return undefined;
	return rows.find((row) => row.node === node) ?? ancestorRow(rows, node.parent);
}

export function nodeOpen(choices: NodeChoices, node: TreeNode): boolean {
	return sectionOpen(choices[node.id], node.live);
}

/** Drops every choice whose node is gone or whose default has since changed; the same object when none did. */
export function pruneNodeChoices(
	choices: NodeChoices,
	defaults: Readonly<Record<string, boolean>>,
): NodeChoices {
	const entries = Object.entries(choices);
	const kept = entries.filter(([id, choice]) => choice.defaultOpen === defaults[id]);
	return kept.length === entries.length ? choices : Object.fromEntries(kept);
}

/** The subagents above a nested record, outermost first; a parent the client no longer holds ends the walk. */
export function resourceAncestors(
	record: Resource,
	held: readonly Resource[],
): ResourceOpenTarget[] {
	const subagents = new Map(
		held.flatMap((resource) =>
			resource.kind === "subagent" ? [[resource.summary.childSessionId, resource] as const] : [],
		),
	);
	const ancestors: ResourceOpenTarget[] = [];
	const seen = new Set<string>();
	for (let parentId = resourceParentId(record); parentId !== undefined && !seen.has(parentId); ) {
		seen.add(parentId);
		const parent = subagents.get(parentId);
		if (!parent) {
			ancestors.unshift({ resource: "subagent", resourceId: parentId });
			break;
		}
		ancestors.unshift(resourceOpenTarget(parent));
		parentId = resourceParentId(parent);
	}
	return ancestors;
}
