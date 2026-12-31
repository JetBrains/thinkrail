import { beforeEach, expect, test } from "bun:test";
import {
	type BackgroundCommandSummary,
	CHAT_RESOURCES_PROTOCOL_VERSION,
	type SessionResources,
} from "@thinkrail/contracts";
import {
	selectChatResourceAuthority,
	selectChatResourceGroups,
	selectChatResourceIsolatedRefresh,
	selectChatResourceOldest,
	selectChatResourceProjection,
	selectChatResourcesStaleness,
	useAppStore,
} from "./index";

const scope = { workspaceId: "resources-workspace", sessionId: "resources-session" };
const command = (status: BackgroundCommandSummary["status"]): BackgroundCommandSummary => ({
	id: status,
	sessionId: scope.sessionId,
	name: status,
	command: "echo hello",
	status,
	startedAt: 1,
});
const snapshot: SessionResources = {
	...scope,
	commands: [
		command("running"),
		command("stopping"),
		command("completed"),
		command("error"),
		command("stopped"),
	],
	subagents: ["queued", "running", "completed", "error", "aborted"].map((status) => ({
		childSessionId: status,
		parentSessionId: scope.sessionId,
		task: "inspect",
		createdAt: "2026-01-01",
		status,
	})) as SessionResources["subagents"],
};
const state = useAppStore.getState;
const projection = () => selectChatResourceProjection(state(), scope);
const read = () => ({
	...scope,
	connectionGeneration: state().connectionGeneration,
	revision: projection()?.revision ?? -1,
});

beforeEach(() => {
	useAppStore.setState({
		resourceSnapshots: {},
		resourceRevision: 0,
		removedWorkspaceIds: {},
		deletedSessionsByWorkspace: {},
		status: "connected",
		connectionGeneration: 4,
		protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
	});
});

test("selectors count stopping commands and queued children, keeping terminal groups separate", () => {
	const groups = selectChatResourceGroups(snapshot);
	expect(groups.activeCount).toBe(4);
	expect(groups.commands.map((item) => item.status)).toEqual(["running", "stopping"]);
	expect(groups.subagents.map((item) => item.status)).toEqual(["queued", "running"]);
	expect(groups.finishedCommands.map((item) => item.status).sort()).toEqual([
		"completed",
		"error",
		"stopped",
	]);
	expect(groups.finishedSubagents.map((item) => item.status).sort()).toEqual([
		"aborted",
		"completed",
		"error",
	]);
	expect(selectChatResourceGroups(null).activeCount).toBe(0);
});

test("finished totals come from the host's history, else from the snapshot an older host sent", () => {
	expect(selectChatResourceGroups(snapshot).history).toEqual({
		commands: { done: 0, failed: 2, stopped: 1, interrupted: 0 },
		subagents: { done: 1, failed: 1, stopped: 1, interrupted: 0 },
	});
	expect(selectChatResourceGroups(snapshot).finishedCount).toBe(6);
	const history = {
		commands: { done: 60, failed: 2, stopped: 1, interrupted: 1 },
		subagents: { done: 20, failed: 0, stopped: 2, interrupted: 0 },
	};
	const groups = selectChatResourceGroups({ ...snapshot, history });
	expect(groups.history).toBe(history);
	expect(groups.finishedCount).toBe(86);
});

test("an interrupted run is never live, whatever status it last reported", () => {
	const groups = selectChatResourceGroups({
		...snapshot,
		commands: [{ ...command("running"), interrupted: true }],
		subagents: [],
	});
	expect(groups.commands).toEqual([]);
	expect(groups.finishedCommands).toHaveLength(1);
	expect(groups.history.commands.interrupted).toBe(1);
});

test("paged history continues the chain it was asked from, rides along new windows, and is dropped when it no longer touches them", () => {
	const done = (id: string, finishedAt: number) => ({
		...command("completed"),
		id,
		exitCode: 0,
		finishedAt,
	});
	const page = (...items: ReturnType<typeof done>[]) =>
		items.map((summary) => ({ kind: "command" as const, summary }));
	const history = {
		commands: { done: 7, failed: 0, stopped: 0, interrupted: 0 },
		subagents: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
	};
	const windowed = (...items: ReturnType<typeof done>[]): SessionResources => ({
		...scope,
		commands: [command("running"), ...items],
		subagents: [],
		history,
	});
	const ids = () =>
		selectChatResourceGroups(
			projection()?.snapshot,
			true,
			projection()?.older,
		).finishedCommands.map((item) => item.id);
	const connection = () => ({ ...scope, connectionGeneration: state().connectionGeneration });

	state().invalidateChatResources(scope);
	state().installChatResources(read(), windowed(done("c1", 10), done("c2", 9), done("c3", 8)));
	state().appendChatResourceHistory(
		connection(),
		"command",
		"c3",
		page(done("c4", 7), done("c5", 6)),
	);
	expect(ids()).toEqual(["c1", "c2", "c3", "c4", "c5"]);
	const groups = selectChatResourceGroups(projection()?.snapshot, true, projection()?.older);
	expect(groups.remaining).toEqual({ command: 2, subagent: 0 });

	state().appendChatResourceHistory(connection(), "command", "c3", page(done("stale", 5)));
	expect(ids()).toEqual(["c1", "c2", "c3", "c4", "c5"]);

	state().invalidateChatResources(scope);
	expect(projection()?.older).toHaveLength(2);
	state().installChatResources(read(), windowed(done("c0", 11), done("c1", 10), done("c2", 9)));
	expect(ids()).toEqual(["c0", "c1", "c2", "c3", "c4", "c5"]);

	state().invalidateChatResources(scope);
	state().installChatResources(read(), windowed(done("x1", 30), done("x2", 29), done("x3", 28)));
	expect(ids()).toEqual(["x1", "x2", "x3"]);

	state().appendChatResourceHistory(connection(), "command", "x3", page(done("c0", 11)));
	expect(ids()).toEqual(["x1", "x2", "x3", "c0"]);
	state().setStatus("disconnected");
	state().setStatus("connected");
	state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION, [], []);
	state().invalidateChatResources(scope);
	state().installChatResources(read(), windowed(done("x1", 30), done("x2", 29), done("x3", 28)));
	expect(ids()).toEqual(["x1", "x2", "x3"]);
});

test("subagent history pages by delegation run, each with its subtree and commands, and child commands stay out of the chat's own", () => {
	const node = (
		childSessionId: string,
		at: number,
		patch: Partial<SessionResources["subagents"][number]> = {},
	): SessionResources["subagents"][number] => ({
		childSessionId,
		parentSessionId: scope.sessionId,
		task: childSessionId,
		createdAt: new Date(at - 1).toISOString(),
		...(patch.status === "running" ? {} : { finishedAt: at }),
		status: "completed",
		...patch,
	});
	const owned = (
		id: string,
		owner: string | undefined,
		status: BackgroundCommandSummary["status"],
	) => ({
		...command(status),
		id,
		...(owner ? { ownerSessionId: owner } : {}),
		...(status === "completed" ? { exitCode: 0, finishedAt: 50 } : {}),
	});
	const history = {
		commands: { done: 1, failed: 0, stopped: 0, interrupted: 0 },
		subagents: { done: 9, failed: 0, stopped: 0, interrupted: 0 },
	};
	const windowed = (...runs: SessionResources["subagents"]): SessionResources => ({
		...scope,
		commands: [
			owned("own-live", undefined, "running"),
			owned("own-done", undefined, "completed"),
			owned("watch", "worker", "running"),
		],
		subagents: [
			node("worker", 0, { status: "running" }),
			node("early-scout", 10, { spawnedBy: "worker", depth: 2 }),
			...runs,
		],
		history,
	});
	const groups = () => selectChatResourceGroups(projection()?.snapshot, true, projection()?.older);
	const connection = () => ({ ...scope, connectionGeneration: state().connectionGeneration });
	const finishedIds = () => groups().finishedSubagents.map((child) => child.childSessionId);

	state().invalidateChatResources(scope);
	state().installChatResources(
		read(),
		windowed(node("r1", 100), node("r1-scout", 150, { spawnedBy: "r1", depth: 2 }), node("r2", 90)),
	);
	expect(groups().commands.map((item) => item.id)).toEqual(["own-live"]);
	expect(groups().childCommands.map((item) => item.id)).toEqual(["watch"]);
	expect(groups().finishedCommands.map((item) => item.id)).toEqual(["own-done"]);
	expect(groups().subagents.map((child) => child.childSessionId)).toEqual(["worker"]);
	expect(groups().activeCount).toBe(2);
	expect(finishedIds()).toEqual(["r1-scout", "r1", "r2", "early-scout"]);
	expect(groups().remaining).toEqual({ command: 0, subagent: 5 });
	expect(selectChatResourceOldest(state(), scope, "subagent")?.summary).toMatchObject({
		childSessionId: "r2",
	});

	const page = [
		{ kind: "subagent" as const, summary: node("r3", 80) },
		{ kind: "subagent" as const, summary: node("r3-scout", 85, { spawnedBy: "r3", depth: 2 }) },
		{ kind: "command" as const, summary: owned("r3-watch", "r3-scout", "completed") },
	];
	state().appendChatResourceHistory(connection(), "subagent", "r1", page);
	expect(finishedIds()).not.toContain("r3");
	state().appendChatResourceHistory(connection(), "subagent", "r2", page);
	expect(finishedIds()).toEqual(["r1-scout", "r1", "r2", "r3-scout", "r3", "early-scout"]);
	expect(groups().childCommands.map((item) => item.id)).toEqual(["watch", "r3-watch"]);
	expect(groups().finishedCommands.map((item) => item.id)).toEqual(["own-done"]);
	expect(selectChatResourceOldest(state(), scope, "subagent")?.summary).toMatchObject({
		childSessionId: "r3",
	});

	state().invalidateChatResources(scope);
	state().installChatResources(
		read(),
		windowed(
			node("r0", 110),
			node("r1", 100),
			node("r1-scout", 150, { spawnedBy: "r1", depth: 2 }),
		),
	);
	expect(finishedIds()).toEqual(["r1-scout", "r0", "r1", "r2", "r3-scout", "r3", "early-scout"]);
	expect(groups().childCommands.map((item) => item.id)).toEqual(["watch", "r3-watch"]);
});

test("held older runs take a mutation's isolated result and a re-read page, so a later window never revives stale controls", () => {
	const run = (
		childSessionId: string,
		at: number,
		isolated?: SessionResources["subagents"][number]["isolated"],
	): SessionResources["subagents"][number] => ({
		childSessionId,
		parentSessionId: scope.sessionId,
		task: childSessionId,
		createdAt: new Date(at - 1).toISOString(),
		finishedAt: at,
		status: "completed",
		...(isolated ? { isolated } : {}),
	});
	const ready = { state: "ready" as const, files: 2, baseTree: "base", headTree: "head" };
	const applied = { ...ready, state: "applied" as const, appliedBy: "user" as const };
	const windowed = (...runs: SessionResources["subagents"]): SessionResources => ({
		...scope,
		commands: [],
		subagents: runs,
		history: {
			commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
			subagents: { done: 5, failed: 0, stopped: 0, interrupted: 0 },
		},
	});
	const connection = () => ({ ...scope, connectionGeneration: state().connectionGeneration });
	const held = (id: string) =>
		[
			...(projection()?.snapshot?.subagents ?? []),
			...(projection()?.older ?? []).flatMap((record) =>
				record.kind === "subagent" ? [record.summary] : [],
			),
		].find((summary) => summary.childSessionId === id);
	const page = (...runs: SessionResources["subagents"]) =>
		runs.map((summary) => ({ kind: "subagent" as const, summary }));

	state().invalidateChatResources(scope);
	state().installChatResources(read(), windowed(run("r1", 100), run("r2", 90)));
	expect(selectChatResourceIsolatedRefresh(state(), scope, new Set())).toBeUndefined();
	state().appendChatResourceHistory(
		connection(),
		"subagent",
		"r2",
		page(run("r3", 80, ready), run("r4", 70), run("r5", 60, ready)),
	);
	expect(selectChatResourceIsolatedRefresh(state(), scope, new Set())).toEqual({
		before: { kind: "subagent", summary: run("r2", 90) },
		runs: 3,
	});
	expect(selectChatResourceIsolatedRefresh(state(), scope, new Set(["r3", "r4"]))).toEqual({
		before: { kind: "subagent", summary: run("r4", 70) },
		runs: 1,
	});

	state().setChatResourceIsolated(connection(), "r3", applied);
	expect(held("r3")?.isolated).toEqual(applied);
	state().invalidateChatResources(scope);
	state().installChatResources(read(), windowed(run("r0", 110), run("r1", 100), run("r2", 90)));
	expect(held("r3")?.isolated).toEqual(applied);

	state().setChatResourceIsolated(connection(), "r5", undefined);
	expect(held("r5")).toEqual(run("r5", 60));
	state().setChatResourceIsolated({ ...scope, connectionGeneration: 1 }, "r3", ready);
	expect(held("r3")?.isolated).toEqual(applied);

	const reading = read();
	state().refreshChatResourceHistory(reading, page(run("r3", 80, ready), run("r9", 10)));
	expect(held("r3")?.isolated).toEqual(ready);
	expect(held("r9")).toBeUndefined();
	state().invalidateChatResources(scope);
	state().refreshChatResourceHistory(reading, page(run("r3", 80)));
	expect(held("r3")?.isolated).toEqual(ready);
});

test("atomic invalidation and installation preserve stale snapshots and reject old revisions", () => {
	state().invalidateChatResources(scope);
	const first = read();
	state().installChatResources(first, snapshot);
	expect(selectChatResourceAuthority(state(), scope)).toBe(true);
	state().invalidateChatResources(scope);
	expect(projection()?.snapshot).toBe(snapshot);
	expect(selectChatResourceAuthority(state(), scope)).toBe(false);
	state().installChatResources(first, { ...snapshot, commands: [] });
	state().failChatResources(first, "old error", true);
	expect(projection()?.snapshot).toBe(snapshot);
	expect(projection()?.error).toBeNull();
	state().failChatResources(read(), "read failed", true);
	expect(projection()).toMatchObject({ snapshot, fresh: false, error: "read failed" });
	state().installChatResources(read(), snapshot);
	expect(projection()).toMatchObject({ fresh: true, error: null });
});

test("workspace and session response identity cannot cross authority", () => {
	state().invalidateChatResources(scope);
	state().installChatResources(read(), { ...snapshot, sessionId: "foreign" });
	state().installChatResources(read(), { ...snapshot, workspaceId: "foreign" });
	expect(projection()?.snapshot).toBeNull();
});

test("disconnect preserves stale data; reconnect fences late responses and old hosts clear it", () => {
	state().invalidateChatResources(scope);
	const first = read();
	state().installChatResources(first, snapshot);
	state().setStatus("disconnected");
	expect(projection()).toMatchObject({ snapshot, fresh: false });
	expect(selectChatResourceAuthority(state(), scope)).toBe(false);
	state().setStatus("connected");
	state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION, [], []);
	state().installChatResources(first, snapshot);
	expect(selectChatResourceAuthority(state(), scope)).toBe(false);
	state().invalidateChatResources(scope);
	state().installChatResources(read(), snapshot);
	expect(selectChatResourceAuthority(state(), scope)).toBe(true);
	const current = read();
	state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION - 1, [], []);
	expect(state().resourceSnapshots).toEqual({});
	state().installChatResources(current, snapshot);
	expect(state().resourceSnapshots).toEqual({});
});

test("staleness names a dropped socket apart from a failed or in-flight refresh", () => {
	const staleness = () => selectChatResourcesStaleness(state(), scope);
	state().invalidateChatResources(scope);
	expect(staleness()).toBeNull();
	state().installChatResources(read(), snapshot);
	expect(staleness()).toBeNull();
	state().invalidateChatResources(scope);
	expect(staleness()).toBe("refreshing");
	state().failChatResources(read(), "replay namespace is full", true);
	expect(staleness()).toBe("refreshFailed");
	state().failChatResources(read(), "worktree gone", false);
	expect(staleness()).toBe("unavailable");
	state().setStatus("disconnected");
	expect(staleness()).toBe("disconnected");
});

test("clear and rehydrate use distinct revisions so a late read cannot resurrect a projection", () => {
	state().invalidateChatResources(scope);
	const first = read();
	state().clearChatResources(scope);
	state().installChatResources(first, snapshot);
	expect(projection()).toBeUndefined();
	state().invalidateChatResources(scope);
	state().installChatResources(first, snapshot);
	expect(projection()?.snapshot).toBeNull();
	expect(read().revision).toBeGreaterThan(first.revision);
});

test("chat deletion and workspace removal clear projections and fence future arrivals", () => {
	for (const remove of [
		() => state().deleteChat(scope.workspaceId, scope.sessionId),
		() => state().applyWorkspaceRemoved("project", scope.workspaceId),
	]) {
		useAppStore.setState({ deletedSessionsByWorkspace: {}, removedWorkspaceIds: {} });
		state().invalidateChatResources(scope);
		const first = read();
		state().installChatResources(first, snapshot);
		remove();
		state().installChatResources(first, snapshot);
		state().invalidateChatResources(scope);
		expect(projection()).toBeUndefined();
	}
});
