import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { DiffStats, Workspace } from "@thinkrail/contracts";
import { act } from "react";
import { headlessReact } from "../settingsKit/settingsFakeDom.test";
import { useAppStore } from "../store";
import * as wireTransport from "../transport/wireTransport";
import {
	loadProjectWorkspaces,
	useProjectWorkspaceLists,
	useWorkspaceDiffStats,
} from "./workspaceActions";

const react = headlessReact();
const initial = useAppStore.getState();
let restoreTransport = () => {};

beforeEach(() => {
	useAppStore.setState({ ...initial, workspaces: {}, selectedProjectId: null }, true);
});
afterEach(() => {
	restoreTransport();
	useAppStore.setState(initial, true);
});

const workspace: Workspace = {
	id: "list-workspace",
	projectId: "list-project",
	name: "Work",
	branch: "work",
	worktreePath: "/projects/work",
	baseBranch: "main",
};

function scriptedRequests<T>() {
	const requests: Array<{
		method: string;
		params: unknown;
		resolve: (value: T) => void;
		reject: (error: Error) => void;
	}> = [];
	const transport = {
		request: (method: string, params: unknown) => {
			const response = Promise.withResolvers<T>();
			requests.push({ method, params, resolve: response.resolve, reject: response.reject });
			return response.promise;
		},
	} as unknown as ReturnType<typeof wireTransport.getTransport>;
	const spy = spyOn(wireTransport, "getTransport").mockReturnValue(transport);
	restoreTransport = () => spy.mockRestore();
	return requests;
}

async function mountedLists() {
	let state: ReturnType<typeof useProjectWorkspaceLists> | undefined;
	function Probe() {
		state = useProjectWorkspaceLists();
		return null;
	}
	const render = react.mount();
	await render(<Probe />);
	return () => {
		if (!state) throw new Error("list hook was not mounted");
		return state;
	};
}

test("a failed list stops loading and an explicit retry shares one fresh request", async () => {
	const requests = scriptedRequests<Workspace[]>();
	const lists = await mountedLists();
	let pending: Promise<void> | undefined;
	await act(async () => {
		pending = lists().load(workspace.projectId);
		expect(lists().load(workspace.projectId)).toBe(pending);
	});
	expect(requests).toHaveLength(1);
	await act(async () => {
		requests[0]?.reject(new Error("list unavailable"));
		await pending;
	});
	expect(lists().failed(workspace.projectId)).toBe(true);
	expect(useAppStore.getState().workspaces[workspace.projectId]).toBeUndefined();
	expect(requests).toHaveLength(1);

	await act(async () => {
		pending = lists().load(workspace.projectId);
		expect(lists().load(workspace.projectId)).toBe(pending);
	});
	expect(lists().failed(workspace.projectId)).toBe(false);
	expect(requests).toHaveLength(2);
	await act(async () => {
		requests[1]?.resolve([workspace]);
		await pending;
	});
	expect(useAppStore.getState().workspaces[workspace.projectId]).toEqual([workspace]);
	expect(lists().failed(workspace.projectId)).toBe(false);
});

test("a failed refresh preserves the already loaded rows", async () => {
	useAppStore.getState().setWorkspaces(workspace.projectId, [workspace]);
	const requests = scriptedRequests<Workspace[]>();
	const lists = await mountedLists();
	await act(async () => {
		const pending = lists().load(workspace.projectId);
		requests[0]?.reject(new Error("refresh unavailable"));
		await pending;
	});
	expect(lists().failed(workspace.projectId)).toBe(true);
	expect(useAppStore.getState().workspaces[workspace.projectId]).toEqual([workspace]);
});

async function mountedStats() {
	let stats: DiffStats | null = null;
	function Probe({ selected }: { selected: Workspace | null }) {
		stats = useWorkspaceDiffStats(selected);
		return null;
	}
	const render = react.mount();
	return {
		select: (selected: Workspace | null) => render(<Probe selected={selected} />),
		value: () => stats,
	};
}

test("diff statistics arrive separately and cannot label a different workspace", async () => {
	const requests = scriptedRequests<DiffStats>();
	const stats = await mountedStats();
	await stats.select(null);
	expect(requests).toHaveLength(0);
	await stats.select(workspace);
	expect(requests[0]?.method).toBe("workspace.diffStats");
	expect(requests[0]?.params).toEqual({ id: workspace.id });
	expect(stats.value()).toBeNull();
	const other = { ...workspace, id: "other-workspace" };
	await stats.select(other);
	await act(async () => requests[0]?.resolve({ added: 10, removed: 1 }));
	expect(stats.value()).toBeNull();
	await act(async () => requests[1]?.resolve({ added: 20, removed: 2 }));
	expect(stats.value()).toEqual({ added: 20, removed: 2 });
	await stats.select(null);
	expect(stats.value()).toBeNull();
});

test("diff statistics reject obsolete base and connection results and refresh on file changes", async () => {
	const requests = scriptedRequests<DiffStats>();
	const stats = await mountedStats();
	await stats.select(workspace);
	await act(async () => requests[0]?.resolve({ added: 10, removed: 1 }));
	expect(stats.value()).toEqual({ added: 10, removed: 1 });
	await stats.select({ ...workspace, diffBase: "another-base" });
	expect(stats.value()).toBeNull();
	await act(async () => useAppStore.setState({ connectionGeneration: 1 }));
	expect(requests).toHaveLength(3);
	await act(async () => requests[1]?.resolve({ added: 30, removed: 3 }));
	expect(stats.value()).toBeNull();
	await act(async () => requests[2]?.resolve({ added: 40, removed: 4 }));
	expect(stats.value()).toEqual({ added: 40, removed: 4 });
	await act(async () => {
		useAppStore.getState().noteFsChanged({
			workspaceId: workspace.id,
			paths: ["changed.ts"],
			truncated: false,
			skillChange: "none",
		});
	});
	expect(requests).toHaveLength(4);
	await act(async () => requests[3]?.resolve({ added: 50, removed: 5 }));
	expect(stats.value()).toEqual({ added: 50, removed: 5 });
	const invalidate = () =>
		useAppStore.getState().noteFsChanged({
			workspaceId: workspace.id,
			paths: ["changed-again.ts"],
			truncated: false,
			skillChange: "none",
		});
	await act(async () => invalidate());
	await act(async () => requests[4]?.reject(new Error("statistics unavailable")));
	expect(stats.value()).toBeNull();
	await act(async () => invalidate());
	await act(async () => requests[5]?.resolve({ added: 60, removed: 6 }));
	expect(stats.value()).toEqual({ added: 60, removed: 6 });
});

test("reconnect clears an old failure and an old rejection cannot disturb the new list request", async () => {
	const requests = scriptedRequests<Workspace[]>();
	const lists = await mountedLists();
	await act(async () => {
		const failed = lists().load(workspace.projectId);
		requests[0]?.reject(new Error("first connection failed"));
		await failed;
	});
	expect(lists().failed(workspace.projectId)).toBe(true);
	await act(async () => useAppStore.setState({ connectionGeneration: 1 }));
	expect(lists().failed(workspace.projectId)).toBe(false);
	let old: Promise<void> | undefined;
	await act(async () => {
		old = lists().load(workspace.projectId);
	});
	await act(async () => useAppStore.setState({ connectionGeneration: 2 }));
	expect(lists().failed(workspace.projectId)).toBe(false);
	let current: Promise<void> | undefined;
	await act(async () => {
		current = lists().load(workspace.projectId);
	});
	expect(requests).toHaveLength(3);
	await act(async () => {
		requests[1]?.reject(new Error("old connection rejected late"));
		await old;
	});
	expect(lists().failed(workspace.projectId)).toBe(false);
	await act(async () => expect(lists().load(workspace.projectId) === current).toBe(true));
	expect(requests).toHaveLength(3);
	await act(async () => {
		requests[2]?.resolve([workspace]);
		await current;
	});
	expect(useAppStore.getState().workspaces[workspace.projectId]).toEqual([workspace]);
});

test("a list reply from an old connection cannot overwrite the new connection's rows", async () => {
	const requests = scriptedRequests<Workspace[]>();
	const old = loadProjectWorkspaces(workspace.projectId);
	useAppStore.setState({ connectionGeneration: 1 });
	const current = loadProjectWorkspaces(workspace.projectId);
	const updated = { ...workspace, name: "Current name" };
	requests[1]?.resolve([updated]);
	await current;
	requests[0]?.resolve([workspace]);
	await old;
	expect(useAppStore.getState().workspaces[workspace.projectId]).toEqual([updated]);
});
