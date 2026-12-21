import { expect, test } from "bun:test";
import type { BackgroundCommandSummary, SubagentResourceSummary } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import {
	buildDelegationTree,
	liveDescendants,
	type NodeChoices,
	nodeOpen,
	pinnedRows,
	pruneNodeChoices,
	resourceAncestors,
	rosterNodeDefaults,
	type TreeNode,
	treeRows,
} from "./delegationTree";
import {
	type Resource,
	resourceActivity,
	resourceName,
	resourceOpenTarget,
	toResources,
} from "./resourceRow";

const subagent = (
	childSessionId: string,
	start: number,
	patch: Partial<SubagentResourceSummary> = {},
): SubagentResourceSummary => ({
	childSessionId,
	parentSessionId: "chat",
	roleName: childSessionId,
	task: childSessionId,
	status: "running",
	createdAt: new Date(start).toISOString(),
	...patch,
});
const done = (finishedAt: number, patch: Partial<SubagentResourceSummary> = {}) => ({
	status: "completed" as const,
	finishedAt,
	...patch,
});
const command = (
	id: string,
	owner: string,
	patch: Partial<BackgroundCommandSummary> = {},
): BackgroundCommandSummary => ({
	id,
	sessionId: "chat",
	ownerSessionId: owner,
	name: id,
	command: "bun test",
	status: "running",
	startedAt: 5,
	...patch,
});

const subagents = [
	subagent("worker", 1),
	subagent("scout", 3, { spawnedBy: "worker", depth: 2 }),
	subagent("deep", 4, { spawnedBy: "scout", depth: 3, ...done(40, { status: "error" }) }),
	subagent("reviewer", 2, { spawnedBy: "worker", depth: 2, ...done(30) }),
	subagent("early", 0, done(20)),
	subagent("late", 0, done(50)),
	subagent("orphan", 6, { spawnedBy: "gone", depth: 2 }),
	subagent("closed", 0, { ...done(10), status: "aborted" }),
	subagent("closed-child", 1, { spawnedBy: "closed", depth: 2, ...done(9), interrupted: true }),
];
const commands = [command("watch", "worker"), command("lost", "missing", { startedAt: 7 })];
const ids = (nodes: readonly TreeNode[]) => nodes.map((node) => node.id);
const tree = () => buildDelegationTree(toResources(commands, subagents));
const search = (roots: readonly TreeNode[], id: string): TreeNode | undefined => {
	for (const node of roots) {
		const found = node.id === id ? node : search(node.children, id);
		if (found) return found;
	}
	return undefined;
};
const find = (roots: readonly TreeNode[], id: string): TreeNode => {
	const found = search(roots, id);
	if (!found) throw new Error(`missing ${id}`);
	return found;
};

test("nodes sit under the subagent that started them, orphans at level 1, live first by start then settled newest first", () => {
	const roots = tree();
	expect(ids(roots)).toEqual(["worker", "orphan", "lost", "late", "early", "closed"]);
	const worker = find(roots, "worker");
	expect(ids(worker.children)).toEqual(["scout", "watch", "reviewer"]);
	expect(find(roots, "deep")).toMatchObject({ level: 3, live: false });
	expect(find(roots, "scout")).toMatchObject({ level: 2, live: true });
	expect(find(roots, "orphan").level).toBe(1);
	expect(liveDescendants(worker)).toEqual({ subagents: 1, commands: 1 });
	expect(liveDescendants(find(roots, "late"))).toEqual({ subagents: 0, commands: 0 });
});

test("a settled parent with a live child is live, and a cycle roots itself instead of looping", () => {
	const roots = buildDelegationTree(
		toResources(
			[],
			[
				subagent("parent", 0, done(5)),
				subagent("child", 1, { spawnedBy: "parent", depth: 2 }),
				subagent("a", 0, { spawnedBy: "b", depth: 2, ...done(3) }),
				subagent("b", 0, { spawnedBy: "a", depth: 2, ...done(2) }),
			],
		),
	);
	expect(find(roots, "parent").live).toBe(true);
	expect(ids(roots)).toEqual(["parent", "a", "b"]);
});

test("rows follow each node's openness: open ones show their children, collapsed ones count what they hide and its worst outcome", () => {
	const roots = tree();
	const choices: NodeChoices = {};
	const open = (node: TreeNode) => nodeOpen(choices, node);
	const rows = treeRows(roots, roots, open, new Set());
	expect(rows.map((row) => [row.node.id, row.node.level, row.expanded, row.hidden])).toEqual([
		["worker", 1, true, 0],
		["scout", 2, true, 0],
		["deep", 3, undefined, 0],
		["watch", 2, undefined, 0],
		["reviewer", 2, undefined, 0],
		["orphan", 1, undefined, 0],
		["lost", 1, undefined, 0],
		["late", 1, undefined, 0],
		["early", 1, undefined, 0],
		["closed", 1, false, 1],
	]);
	const deep = rows.find((row) => row.node.id === "deep");
	expect(deep).toMatchObject({ posinset: 1, setsize: 1, last: true });
	expect(deep?.guides).toEqual([{ depth: 2, continues: true }]);
	expect(rows.find((row) => row.node.id === "closed")?.worst).toBe("interrupted");
	expect(rows.find((row) => row.node.id === "worker")).toMatchObject({ posinset: 1, setsize: 6 });

	const collapsed = treeRows(roots, roots, (node) => node.id !== "worker", new Set());
	expect(collapsed[0]).toMatchObject({ expanded: false, hidden: 4, worst: "failed" });
	expect(collapsed[1]?.node.id).toBe("orphan");
});

test("a collapsed node rolls its hidden rows up worst first: needs you > failed > live > interrupted > stopped", () => {
	const asking = (state: "open" | "answered", route: "user" | "parent") => ({
		questions: [
			{
				questionId: "q",
				question: "Which?",
				path: ["lead", "asker"],
				route,
				state,
				askedAt: 1,
			},
		],
	});
	const worst = (children: SubagentResourceSummary[]) => {
		const roots = buildDelegationTree(toResources([], [subagent("lead", 0), ...children]));
		return treeRows(roots, roots, () => false, new Set())[0]?.worst;
	};
	const child = (id: string, patch: Partial<SubagentResourceSummary>) =>
		subagent(id, 1, { spawnedBy: "lead", depth: 2, ...patch });
	expect(
		worst([child("failed", done(5, { status: "error" })), child("asker", asking("open", "user"))]),
	).toBe("needs-you");
	expect(
		worst([child("failed", done(5, { status: "error" })), child("live", asking("open", "parent"))]),
	).toBe("failed");
	expect(
		worst([child("live", {}), child("cut", done(5, { status: "aborted", interrupted: true }))]),
	).toBe("working");
	expect(
		worst([
			child("cut", done(5, { status: "aborted", interrupted: true })),
			child("stopped", done(6, { status: "aborted" })),
		]),
	).toBe("interrupted");
	expect(worst([child("ok", done(5)), child("also", done(6))])).toBeNull();
	const roots = buildDelegationTree(
		toResources([], [subagent("lead", 0), child("asker", asking("open", "user"))]),
	);
	expect(find(roots, "lead").live).toBe(true);
});

test("a collapsed ancestor keeps its pinned descendants in view, out of its count", () => {
	const roots = tree();
	const rows = treeRows(roots, roots, (node) => node.id !== "worker", new Set(["deep"]));
	expect(rows.slice(0, 2).map((row) => [row.node.id, row.node.level])).toEqual([
		["worker", 1],
		["deep", 3],
	]);
	expect(rows[0]).toMatchObject({ hidden: 3, worst: "working" });
	const settled = roots.filter((node) => !node.live);
	expect(
		pinnedRows(settled, roots, new Set(["closed-child", "late"])).map((row) => row.node.id),
	).toEqual(["late", "closed-child"]);
});

test("a node's default is open while its subtree runs; a choice holds until that default changes or the node goes", () => {
	const groups = {
		subagents: subagents.filter((child) => child.status === "running"),
		finishedSubagents: subagents.filter((child) => child.status !== "running"),
		childCommands: commands,
	};
	const defaults = rosterNodeDefaults(groups);
	expect(defaults).toEqual({ worker: true, scout: true, closed: false });
	const choices: NodeChoices = {
		worker: { open: false, defaultOpen: true },
		closed: { open: true, defaultOpen: false },
		gone: { open: true, defaultOpen: true },
	};
	const pruned = pruneNodeChoices(choices, defaults);
	expect(pruned).toEqual({
		worker: { open: false, defaultOpen: true },
		closed: { open: true, defaultOpen: false },
	});
	expect(pruneNodeChoices(pruned, defaults)).toBe(pruned);
	expect(pruneNodeChoices(pruned, { ...defaults, worker: false })).toEqual({
		closed: { open: true, defaultOpen: false },
	});
	const roots = tree();
	expect(nodeOpen(pruned, find(roots, "worker"))).toBe(false);
	expect(nodeOpen(pruned, find(roots, "scout"))).toBe(true);
	expect(nodeOpen(pruned, find(roots, "closed"))).toBe(true);
});

test("ancestors run outermost first and stop at a parent the client no longer holds", () => {
	const held: Resource[] = toResources(commands, subagents);
	const deep = held.find(
		(resource) => resource.kind === "subagent" && resource.summary.childSessionId === "deep",
	);
	const watch = held.find(
		(resource) => resource.kind === "command" && resource.summary.id === "watch",
	);
	const orphan = held.find(
		(resource) => resource.kind === "subagent" && resource.summary.childSessionId === "orphan",
	);
	if (!deep || !watch || !orphan) throw new Error("missing fixtures");
	expect(resourceAncestors(deep, held)).toEqual([
		{ resource: "subagent", resourceId: "worker", name: "worker" },
		{ resource: "subagent", resourceId: "scout", name: "scout" },
	]);
	expect(resourceAncestors(watch, held).map((target) => target.resourceId)).toEqual(["worker"]);
	expect(resourceAncestors(orphan, held)).toEqual([{ resource: "subagent", resourceId: "gone" }]);
	expect(resourceAncestors(held[0] as Resource, [])).toEqual([
		{ resource: "subagent", resourceId: "worker" },
	]);
});

test("a best-of batch's candidates nest under one row of their own, named for the batch", () => {
	const batch = (label: string) => ({ id: "b_000000000001", kind: "best-of" as const, label });
	const roots = buildDelegationTree(
		toResources(
			[],
			[
				subagent("cand-a", 10, { batch: batch("A"), task: "Fix it.\nDetails" }),
				subagent("cand-b", 12, { batch: batch("B"), task: "Fix it.\nDetails", ...done(60) }),
				subagent("solo", 11),
			],
		),
	);
	const group = roots.find((node) => node.resource.kind === "batch");
	expect(group?.id).toBe("batch:b_000000000001");
	expect(group?.children.map((node) => node.id)).toEqual(["cand-a", "cand-b"]);
	expect(group?.live).toBe(true);
	expect(roots.map((node) => node.id)).toEqual(["batch:b_000000000001", "solo"]);
	if (group?.resource.kind !== "batch") throw new Error("no batch row");
	expect(resourceName(t, group.resource)).toBe("Best of 2");
	expect(resourceActivity(t, group.resource)).toBe("Fix it.");
	expect(resourceName(t, group.children[0]?.resource as Resource)).toBe("Candidate A");
	expect(resourceOpenTarget(group.resource, t)).toEqual({
		resource: "batch",
		resourceId: "b_000000000001",
		name: "Best of 2",
	});
	expect(liveDescendants(group)).toEqual({ subagents: 1, commands: 0 });
});
