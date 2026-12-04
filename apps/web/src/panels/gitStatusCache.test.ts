import { expect, mock, test } from "bun:test";
import type { GitStatus } from "@thinkrail/contracts";

type Reply = { resolve: (status: GitStatus) => void; reject: (error: unknown) => void };
const replies: Reply[] = [];
const actualTransport = await import("../transport");
const transport = {
	request: () =>
		new Promise<GitStatus>((resolve, reject) => {
			replies.push({ resolve, reject });
		}),
};
mock.module("../transport", () => ({
	...actualTransport,
	getTransport: () => transport,
}));

const { RequestError } = actualTransport;
const { useAppStore } = await import("../store");
const { GIT_STATUS_CACHE_SIZE, peekGitStatus, readGitStatus } = await import("./gitStatusCache");

const status = (branch: string): GitStatus => ({ branch, changes: [] });
const branch = { kind: "branch" } as const;

async function read(workspaceId: string, scope: Parameters<typeof readGitStatus>[1], ref: string) {
	const done = readGitStatus(workspaceId, scope, ref);
	replies.shift()?.resolve(status(`${workspaceId}:${ref}`));
	return done;
}

test("a read status is returned only for the same workspace, scope and target ref", async () => {
	await read("ws-a", branch, "main");
	expect(peekGitStatus("ws-a", branch, "main")?.branch).toBe("ws-a:main");
	expect(peekGitStatus("ws-a", branch, "develop")).toBeNull();
	expect(peekGitStatus("ws-a", { kind: "uncommitted" }, "")).toBeNull();
	expect(peekGitStatus("ws-b", branch, "main")).toBeNull();
});

test("a vanished commit forgets its entry", async () => {
	const scope = { kind: "commit", sha: "abc" } as const;
	await read("ws-a", scope, "");
	const failed = readGitStatus("ws-a", scope, "");
	replies.shift()?.reject(new RequestError("UNKNOWN_COMMIT", "gone"));
	await expect(failed).rejects.toThrow("gone");
	expect(peekGitStatus("ws-a", scope, "")).toBeNull();
});

test("concurrent reads share one request until it settles", async () => {
	const files = readGitStatus("ws-joined", branch, "main");
	const review = readGitStatus("ws-joined", branch, "main");
	const calls = replies.splice(0);
	for (const call of calls) call.resolve(status("shared"));
	expect(await Promise.all([files, review])).toEqual([status("shared"), status("shared")]);
	expect(calls).toHaveLength(1);
	expect(await read("ws-joined", branch, "main")).toEqual(status("ws-joined:main"));
});

test("an older tick's reply that lands last does not overwrite a newer one", async () => {
	const older = readGitStatus("ws-order", branch, "main");
	useAppStore.setState(({ fsChangesByWorkspace }) => ({
		fsChangesByWorkspace: {
			...fsChangesByWorkspace,
			"ws-order": { tick: 1, paths: ["a.txt"], truncated: false },
		},
	}));
	const newer = readGitStatus("ws-order", branch, "main");
	const [first, second] = replies.splice(0, 2);
	second?.resolve(status("newer"));
	await newer;
	first?.resolve(status("older"));
	await older;
	expect(peekGitStatus("ws-order", branch, "main")?.branch).toBe("newer");
});

test("the cache keeps only the most recently used entries", async () => {
	await read("ws-lru", branch, "keep");
	for (let index = 0; index < GIT_STATUS_CACHE_SIZE - 1; index += 1) {
		await read("ws-lru", branch, `fill-${index}`);
	}
	expect(peekGitStatus("ws-lru", branch, "keep")).not.toBeNull();
	await read("ws-lru", branch, "overflow");
	expect(peekGitStatus("ws-lru", branch, "keep")).not.toBeNull();
	expect(peekGitStatus("ws-lru", branch, "fill-0")).toBeNull();
});

test("removing a workspace drops its entries", async () => {
	await read("ws-gone", branch, "main");
	await read("ws-kept", branch, "main");
	useAppStore.setState({
		removedWorkspaceIds: { ...useAppStore.getState().removedWorkspaceIds, "ws-gone": true },
	});
	expect(peekGitStatus("ws-gone", branch, "main")).toBeNull();
	expect(peekGitStatus("ws-kept", branch, "main")).not.toBeNull();
	await read("ws-gone", branch, "main");
	expect(peekGitStatus("ws-gone", branch, "main")).toBeNull();
});
