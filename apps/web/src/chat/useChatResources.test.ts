import { beforeEach, expect, test } from "bun:test";
import {
	type BackgroundCommandOutputResult,
	CHAT_RESOURCES_PROTOCOL_VERSION,
	type ResourceHistoryPage,
	type SessionResources,
} from "@thinkrail/contracts";
import { type ChatResourceScope, selectChatResourceProjection, useAppStore } from "@/store";
import { RequestError } from "@/transport";
import type { DetailPollScheduler } from "./detailPolling";
import {
	createChatResourceControls,
	createChatResourceSyncs,
	isChatResourcesKnownUnsupported,
	type ResourceActionState,
	startChatResourceSync,
	startCommandLogPolling,
} from "./useChatResources";

const scope = { workspaceId: "w-resource", sessionId: "s-resource" };
const snapshot: SessionResources = {
	...scope,
	commands: [
		{
			id: "cmd",
			sessionId: scope.sessionId,
			name: "build",
			command: "bun run build",
			status: "running",
			startedAt: 1,
		},
	],
	subagents: [
		{
			childSessionId: "child",
			parentSessionId: scope.sessionId,
			task: "inspect",
			status: "queued",
			createdAt: "2026-01-01",
		},
	],
	mcpServers: [
		{ name: "docs", state: "connected", toolCount: 2, transport: "stdio" },
		{ name: "broken", state: "failed", transport: "http" },
	],
};
const state = useAppStore.getState;
const projection = () => selectChatResourceProjection(state(), scope);
const flush = async () => {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
};
function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

test("only a known older protocol retires resource-only UI", () => {
	expect(isChatResourcesKnownUnsupported(null)).toBe(false);
	expect(isChatResourcesKnownUnsupported(CHAT_RESOURCES_PROTOCOL_VERSION)).toBe(false);
	expect(isChatResourcesKnownUnsupported(CHAT_RESOURCES_PROTOCOL_VERSION - 1)).toBe(true);
});

beforeEach(() => {
	useAppStore.setState({
		status: "connected",
		connectionGeneration: 10,
		protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
		resourceSnapshots: {},
		resourceRevision: 0,
		removedWorkspaceIds: {},
		deletedSessionsByWorkspace: {},
	});
});

function manualScheduler() {
	const timers = new Map<number, { run: () => void; delayMs: number }>();
	let next = 0;
	const scheduler: DetailPollScheduler = {
		set: (run, delayMs) => {
			timers.set(++next, { run, delayMs });
			return next;
		},
		clear: (timer) => {
			timers.delete(timer as number);
		},
	};
	return {
		scheduler,
		delays: () => [...timers.values()].map((timer) => timer.delayMs),
		fire: () => {
			const pending = [...timers];
			timers.clear();
			for (const [, timer] of pending) timer.run();
		},
	};
}

function syncFixture(timers = manualScheduler()) {
	const reads: ReturnType<typeof deferred<SessionResources>>[] = [];
	let invalidate: (scope: ChatResourceScope) => void = () => {};
	let unsubscribed = false;
	const sync = startChatResourceSync(scope, {
		state,
		scheduler: timers.scheduler,
		read: () => {
			const read = deferred<SessionResources>();
			reads.push(read);
			return read.promise;
		},
		subscribe: (listener) => {
			invalidate = listener;
			return () => {
				unsubscribed = true;
			};
		},
	});
	return {
		reads,
		sync,
		timers,
		invalidate: (changed = scope) => invalidate(changed),
		unsubscribed: () => unsubscribed,
	};
}

test("mount hydration and scoped invalidations coalesce behind one read, rejecting its obsolete result", async () => {
	const f = syncFixture();
	expect(f.reads).toHaveLength(1);
	f.invalidate({ ...scope, sessionId: "other" });
	f.invalidate({ ...scope, workspaceId: "other" });
	expect(projection()?.revision).toBe(1);
	f.invalidate();
	f.invalidate();
	expect(f.reads).toHaveLength(1);
	f.reads[0]?.resolve(snapshot);
	await flush();
	expect(projection()?.snapshot).toBeNull();
	expect(f.reads).toHaveLength(2);
	f.invalidate();
	f.reads[1]?.resolve({ ...snapshot, commands: [] });
	await flush();
	expect(projection()?.snapshot).toBeNull();
	expect(f.reads).toHaveLength(3);
	f.reads[2]?.resolve(snapshot);
	await flush();
	expect(projection()).toMatchObject({ snapshot, fresh: true });
	f.sync.dispose();
	expect(f.unsubscribed()).toBe(true);
});

test("consumers of one chat share a single read and subscription until the last releases", async () => {
	const acquire = createChatResourceSyncs();
	const reads: ReturnType<typeof deferred<SessionResources>>[] = [];
	let subscriptions = 0;
	let unsubscriptions = 0;
	const deps = {
		state,
		scheduler: manualScheduler().scheduler,
		read: () => {
			const read = deferred<SessionResources>();
			reads.push(read);
			return read.promise;
		},
		subscribe: () => {
			subscriptions++;
			return () => {
				unsubscriptions++;
			};
		},
	};
	const chat = acquire(scope, deps);
	const tab = acquire(scope, deps);
	expect(reads).toHaveLength(1);
	expect(subscriptions).toBe(1);
	reads[0]?.resolve(snapshot);
	await flush();
	expect(projection()).toMatchObject({ snapshot, fresh: true });
	chat.release();
	chat.release();
	expect(unsubscriptions).toBe(0);
	tab.refresh();
	expect(reads).toHaveLength(2);
	tab.release();
	expect(unsubscriptions).toBe(1);

	const other = acquire({ ...scope, sessionId: "s-other" }, deps);
	useAppStore.setState({ connectionGeneration: 11 });
	const afterReconnect = acquire(scope, deps);
	const again = acquire(scope, deps);
	expect(subscriptions).toBe(3);
	expect(reads).toHaveLength(4);
	other.release();
	afterReconnect.release();
	again.release();
	expect(unsubscriptions).toBe(3);
});

test("dirty invalidations survive a rejected in-flight read and failed refreshes retain stale data", async () => {
	const f = syncFixture();
	f.invalidate();
	f.reads[0]?.reject(new Error("obsolete"));
	await flush();
	expect(projection()?.error).toBeNull();
	expect(f.reads).toHaveLength(2);
	f.reads[1]?.resolve(snapshot);
	await flush();
	f.invalidate();
	f.reads[2]?.reject(new Error("offline"));
	await flush();
	expect(projection()).toMatchObject({ snapshot, fresh: false, error: "offline" });
	f.sync.refresh();
	f.reads[3]?.resolve(snapshot);
	await flush();
	expect(projection()).toMatchObject({ fresh: true, error: null });
	f.sync.dispose();
});

test("each refreshed snapshot re-reads held older runs carrying isolated changes, so another client's apply reaches them", async () => {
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
	const ready = { state: "ready" as const, files: 1, baseTree: "base", headTree: "head" };
	const applied = { ...ready, state: "applied" as const, appliedBy: "user" as const };
	const windowed: SessionResources = {
		...scope,
		commands: [],
		subagents: [run("r1", 100), run("r2", 90)],
		history: {
			commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
			subagents: { done: 4, failed: 0, stopped: 0, interrupted: 0 },
		},
	};
	const reads: ReturnType<typeof deferred<SessionResources>>[] = [];
	const pages: {
		before: { at: number; id: string };
		limit: number;
		page: ReturnType<typeof deferred<ResourceHistoryPage>>;
	}[] = [];
	let invalidate: (changed: ChatResourceScope) => void = () => {};
	const sync = startChatResourceSync(scope, {
		state,
		scheduler: manualScheduler().scheduler,
		read: () => {
			const read = deferred<SessionResources>();
			reads.push(read);
			return read.promise;
		},
		readHistory: (kind, before, limit) => {
			expect(kind).toBe("subagent");
			const page = deferred<ResourceHistoryPage>();
			pages.push({ before, limit, page });
			return page.promise;
		},
		subscribe: (listener) => {
			invalidate = listener;
			return () => {};
		},
	});
	reads[0]?.resolve(windowed);
	await flush();
	expect(pages).toHaveLength(0);
	state().appendChatResourceHistory(
		{ ...scope, connectionGeneration: state().connectionGeneration },
		"subagent",
		"r2",
		[run("r3", 80, ready), run("r4", 70)].map((summary) => ({ kind: "subagent", summary })),
	);

	invalidate(scope);
	reads[1]?.resolve(windowed);
	await flush();
	expect(pages.map(({ before, limit }) => ({ before, limit }))).toEqual([
		{ before: { at: 90, id: "r2" }, limit: 1 },
	]);
	pages[0]?.page.resolve({
		kind: "subagent",
		items: [run("r3", 80, applied)],
		commands: [],
		hasMore: true,
	});
	await flush();
	expect(projection()?.older?.[0]?.summary).toEqual(run("r3", 80, applied));
	expect(pages).toHaveLength(1);
	expect(projection()?.fresh).toBe(true);
	sync.dispose();
});

test("a failed read keeps its error visible and retries on capped backoff until a read succeeds", async () => {
	const f = syncFixture();
	f.reads[0]?.resolve(snapshot);
	await flush();
	f.invalidate();
	for (const [attempt, delay] of [500, 1_500, 5_000, 5_000].entries()) {
		f.reads[attempt + 1]?.reject(new Error("replay namespace is full"));
		await flush();
		expect(projection()).toMatchObject({
			snapshot,
			fresh: false,
			error: "replay namespace is full",
			retrying: true,
		});
		expect(f.timers.delays()).toEqual([delay]);
		f.timers.fire();
	}
	f.reads[5]?.resolve({ ...snapshot, commands: [] });
	await flush();
	expect(projection()).toMatchObject({ fresh: true, error: null });
	expect(f.timers.delays()).toEqual([]);

	f.invalidate();
	f.reads[6]?.reject(new Error("again"));
	await flush();
	expect(f.timers.delays()).toEqual([500]);
	f.sync.refresh();
	expect(f.timers.delays()).toEqual([]);
	f.reads[7]?.reject(new Error("again"));
	await flush();
	expect(f.timers.delays()).toEqual([500]);
	f.sync.dispose();
	expect(f.timers.delays()).toEqual([]);
	expect(f.reads).toHaveLength(8);
});

test("a permanent read failure stays visible without scheduling a retry", async () => {
	const f = syncFixture();
	f.reads[0]?.reject(new RequestError("RESOURCE_UNAVAILABLE", "worktree gone"));
	await flush();
	expect(projection()).toMatchObject({ fresh: false, error: "worktree gone", retrying: false });
	expect(f.timers.delays()).toEqual([]);

	f.invalidate();
	f.reads[1]?.resolve({ ...snapshot, sessionId: "foreign" });
	await flush();
	expect(projection()).toMatchObject({
		fresh: false,
		error: "Resource snapshot belongs to another chat.",
		retrying: false,
	});
	expect(f.timers.delays()).toEqual([]);
	expect(f.reads).toHaveLength(2);
	f.sync.dispose();
});

test("disposed views, generations, unsupported welcomes, cleared entries and tombstones reject late reads", async () => {
	for (const retire of [
		(f: ReturnType<typeof syncFixture>) => f.sync.dispose(),
		() => {
			state().setStatus("disconnected");
			state().setStatus("connected");
			state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION, [], []);
		},
		() => state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION - 1, [], []),
		() => state().clearChatResources(scope),
		() => state().deleteChat(scope.workspaceId, scope.sessionId),
		() => state().applyWorkspaceRemoved("p", scope.workspaceId),
	]) {
		useAppStore.setState({
			status: "connected",
			protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
			resourceSnapshots: {},
			removedWorkspaceIds: {},
			deletedSessionsByWorkspace: {},
		});
		const f = syncFixture();
		retire(f);
		f.reads[0]?.resolve(snapshot);
		await flush();
		expect(projection()?.snapshot ?? null).toBeNull();
		f.sync.dispose();
	}
});

test("mismatched read identity is a visible error, not a catalog installation", async () => {
	const f = syncFixture();
	f.reads[0]?.resolve({ ...snapshot, workspaceId: "foreign" });
	await flush();
	expect(projection()).toMatchObject({
		snapshot: null,
		fresh: false,
		error: "Resource snapshot belongs to another chat.",
	});
	f.sync.dispose();
});

function controlsFixture() {
	state().invalidateChatResources(scope);
	state().installChatResources(
		{
			...scope,
			connectionGeneration: state().connectionGeneration,
			revision: projection()?.revision ?? -1,
		},
		snapshot,
	);
	const requests: { key: string; request: ReturnType<typeof deferred<unknown>> }[] = [];
	let actions: ResourceActionState = {};
	const request = (key: string) => {
		const pending = deferred<unknown>();
		requests.push({ key, request: pending });
		return pending.promise;
	};
	const controls = createChatResourceControls(scope, {
		state,
		stopCommand: (id) => request(`command:${id}`),
		stopSubagent: (id) => request(`subagent:${id}`),
		stopAll: () => request("all"),
		setMcpEnabled: (name, enabled) => request(`mcp:${name}:${enabled ? "on" : "off"}`),
		reconnectMcp: (name) => request(`mcp:${name}:reconnect`),
		onChange: (next) => {
			actions = next;
		},
	});
	return { requests, controls, actions: () => actions };
}

test("MCP controls act only on servers the chat reports and keep one request per server in flight", async () => {
	const f = controlsFixture();
	f.controls.setMcpEnabled("docs", false);
	f.controls.setMcpEnabled("docs", false);
	f.controls.reconnectMcp("docs");
	f.controls.reconnectMcp("broken");
	f.controls.setMcpEnabled("unknown", false);
	expect(f.requests.map((item) => item.key)).toEqual(["mcp:docs:off", "mcp:broken:reconnect"]);
	f.requests[1]?.request.reject(new Error("Reconnect failed"));
	f.requests[0]?.request.resolve({ ok: true });
	await flush();
	expect(f.actions()["mcp:broken"]).toEqual({ pending: false, error: "Reconnect failed" });
	expect(f.actions()["mcp:docs"]).toEqual({ pending: false, error: null });
	f.controls.dispose();
});

test("loading older history asks from the oldest held record, appends once, and reports a failed page on its own key", async () => {
	const finished = (id: string, finishedAt: number) => ({
		id,
		sessionId: scope.sessionId,
		name: id,
		command: "bun test",
		status: "completed" as const,
		exitCode: 0,
		startedAt: 1,
		finishedAt,
	});
	state().invalidateChatResources(scope);
	state().installChatResources(
		{
			...scope,
			connectionGeneration: state().connectionGeneration,
			revision: projection()?.revision ?? -1,
		},
		{ ...snapshot, commands: [finished("newer", 20), finished("older", 10)] },
	);
	const pages: {
		kind: string;
		at: number;
		id: string;
		page: ReturnType<typeof deferred<ResourceHistoryPage>>;
	}[] = [];
	let actions: ResourceActionState = {};
	const controls = createChatResourceControls(scope, {
		state,
		stopCommand: async () => {},
		stopSubagent: async () => {},
		stopAll: async () => {},
		setMcpEnabled: async () => {},
		reconnectMcp: async () => {},
		readHistory: (kind, before) => {
			const page = deferred<ResourceHistoryPage>();
			pages.push({ kind, ...before, page });
			return page.promise;
		},
		onChange: (next) => {
			actions = next;
		},
	});
	controls.loadOlder("command");
	controls.loadOlder("command");
	controls.loadOlder("subagent");
	expect(pages.map(({ kind, at, id }) => ({ kind, at, id }))).toEqual([
		{ kind: "command", at: 10, id: "older" },
	]);
	expect(actions["history:command"]).toEqual({ pending: true, error: null });
	pages[0]?.page.resolve({ kind: "command", items: [finished("oldest", 5)], hasMore: false });
	await flush();
	expect(projection()?.older?.map((record) => record.summary)).toEqual([finished("oldest", 5)]);
	expect(actions["history:command"]).toEqual({ pending: false, error: null });

	controls.loadOlder("command");
	expect(pages[1]).toMatchObject({ kind: "command", at: 5, id: "oldest" });
	pages[1]?.page.reject(new Error("History read failed"));
	await flush();
	expect(actions["history:command"]).toEqual({ pending: false, error: "History read failed" });
	expect(projection()?.older).toHaveLength(1);
	controls.dispose();
});

test("individual controls prevent duplicates, expose row errors and never synthesize terminal state", async () => {
	const f = controlsFixture();
	f.controls.stopCommand("cmd");
	f.controls.stopCommand("cmd");
	f.controls.stopCommand("foreign");
	f.controls.stopSubagent("child");
	f.controls.stopAll();
	expect(f.requests.map((item) => item.key)).toEqual(["command:cmd", "subagent:child"]);
	f.requests[0]?.request.reject(new Error("Command cannot stop"));
	f.requests[1]?.request.resolve({ ok: true });
	await flush();
	expect(f.actions()["command:cmd"]).toEqual({ pending: false, error: "Command cannot stop" });
	expect(f.actions()["subagent:child"]).toEqual({ pending: false, error: null });
	expect(projection()?.snapshot).toBe(snapshot);
	f.controls.stopAll();
	f.controls.stopAll();
	f.controls.stopSubagent("child");
	expect(f.requests.map((item) => item.key)).toEqual(["command:cmd", "subagent:child", "all"]);
	f.requests[2]?.request.reject(new Error("Stop all failed"));
	await flush();
	expect(f.actions().all?.error).toBe("Stop all failed");
	f.controls.dispose();
});

test("stale controls do not dispatch and late acknowledgements/errors cannot affect a new owner", async () => {
	for (const retire of [
		(f: ReturnType<typeof controlsFixture>) => f.controls.dispose(),
		() => state().setStatus("disconnected"),
		() => {
			state().setStatus("connected");
			state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION, [], []);
		},
		() => state().deleteChat(scope.workspaceId, scope.sessionId),
	]) {
		useAppStore.setState({
			status: "connected",
			protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
			removedWorkspaceIds: {},
			deletedSessionsByWorkspace: {},
		});
		const f = controlsFixture();
		f.controls.stopCommand("cmd");
		const before = f.actions();
		retire(f);
		f.controls.stopSubagent("child");
		f.requests[0]?.request.reject(new Error("late"));
		await flush();
		expect(f.requests).toHaveLength(1);
		expect(f.actions()).toBe(before);
		f.controls.dispose();
	}
});

function logFixture() {
	const reads: ReturnType<typeof deferred<BackgroundCommandOutputResult>>[] = [];
	const tasks: (() => void)[] = [];
	const scheduler: DetailPollScheduler = {
		set: (callback) => {
			tasks.push(callback);
			return callback;
		},
		clear: (callback) => {
			const index = tasks.indexOf(callback as () => void);
			if (index !== -1) tasks.splice(index, 1);
		},
	};
	let result: BackgroundCommandOutputResult | null = null;
	let error: string | null = null;
	const polling = startCommandLogPolling(
		{ ...scope, commandId: "cmd" },
		{
			state,
			read: () => {
				const read = deferred<BackgroundCommandOutputResult>();
				reads.push(read);
				return read.promise;
			},
			onResult: (next) => {
				result = next;
				error = null;
			},
			onError: (next) => {
				error = next;
			},
			scheduler,
		},
	);
	return {
		reads,
		tasks,
		polling,
		result: () => result,
		error: () => error,
		tick: () => tasks.shift()?.(),
	};
}
const output = (
	text: string,
	status: "running" | "completed" = "running",
): BackgroundCommandOutputResult => ({
	available: true,
	command: {
		id: "cmd",
		sessionId: scope.sessionId,
		name: "Build",
		command: "build",
		status,
		startedAt: 1,
	},
	output: { text, truncated: true },
});

test("log snapshots replace instead of append and terminal output stops polling", async () => {
	const f = logFixture();
	f.reads[0]?.resolve(output("old tail"));
	await flush();
	expect(f.tasks).toHaveLength(1);
	f.tick();
	f.polling.refresh();
	expect(f.reads).toHaveLength(2);
	f.reads[1]?.resolve(output("new tail", "completed"));
	await flush();
	expect(f.result()).toEqual(output("new tail", "completed"));
	expect(f.tasks).toHaveLength(0);
	f.polling.refresh();
	expect(f.reads).toHaveLength(2);
	f.polling.dispose();
});

test("log errors preserve the previous output, retry transient errors, and stop on permanent unavailable", async () => {
	const f = logFixture();
	f.reads[0]?.resolve(output("before failure"));
	await flush();
	f.tick();
	f.reads[1]?.reject(new Error("Network failed"));
	await flush();
	expect(f.result()).toEqual(output("before failure"));
	expect(f.error()).toBe("Network failed");
	expect(f.tasks).toHaveLength(1);
	f.polling.refresh();
	expect(f.tasks).toHaveLength(0);
	f.reads[2]?.reject(new RequestError("RESOURCE_UNAVAILABLE", "evicted"));
	await flush();
	expect(f.result()).toEqual({ available: false });
	expect(f.error()).toBeNull();
	expect(f.tasks).toHaveLength(0);
	f.polling.refresh();
	expect(f.reads).toHaveLength(3);
	f.polling.dispose();
});

test("unavailable output stops its loop without manufacturing empty logs", async () => {
	const f = logFixture();
	f.reads[0]?.resolve({ available: false });
	await flush();
	expect(f.result()).toEqual({ available: false });
	expect(f.tasks).toHaveLength(0);
	f.polling.dispose();
});

test("closed logs, old connections, foreign responses and removed parents cannot install output", async () => {
	for (const retire of [
		(f: ReturnType<typeof logFixture>) => f.polling.dispose(),
		() => state().setStatus("disconnected"),
		() => {
			state().setStatus("connected");
			state().installWelcomeSnapshot(CHAT_RESOURCES_PROTOCOL_VERSION, [], []);
		},
		() => state().deleteChat(scope.workspaceId, scope.sessionId),
		() => state().applyWorkspaceRemoved("p", scope.workspaceId),
	]) {
		useAppStore.setState({
			status: "connected",
			protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
			removedWorkspaceIds: {},
			deletedSessionsByWorkspace: {},
		});
		const f = logFixture();
		retire(f);
		f.reads[0]?.resolve(output("late"));
		await flush();
		expect(f.result()).toBeNull();
		expect(f.tasks).toHaveLength(0);
		f.polling.dispose();
	}
	useAppStore.setState({
		status: "connected",
		protocolVersion: CHAT_RESOURCES_PROTOCOL_VERSION,
		removedWorkspaceIds: {},
		deletedSessionsByWorkspace: {},
	});
	const f = logFixture();
	const foreign = output("foreign");
	if (foreign.available) foreign.command.id = "foreign";
	f.reads[0]?.resolve(foreign);
	await flush();
	expect(f.result()).toBeNull();
	expect(f.error()).toBe("Command output belongs to another resource.");
	f.polling.dispose();
});
