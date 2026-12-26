import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, Workspace, WsResult } from "@thinkrail/contracts";
import { useIsolatedHost } from "./isolatedHost.fixture";
import { connectClient } from "./testFixtures";

const BIG_FILE_BYTES = 24 * 1024 * 1024;
const host = useIsolatedHost("large-reply");

function gitRepo(path: string): string {
	mkdirSync(path, { recursive: true });
	const result = Bun.spawnSync(
		[
			"sh",
			"-c",
			"git init -q -b main && git -c user.email=t@thinkrail.test -c user.name=test commit -q --allow-empty -m init",
		],
		{ cwd: path, stdout: "pipe", stderr: "pipe" },
	);
	if (!result.success) throw new Error(`git init failed: ${result.stderr.toString()}`);
	return path;
}

test("replies queued behind one larger than Bun's default 16 MiB buffer still arrive on an open socket", async () => {
	const { socket, send, reply, isClosed } = await connectClient(host.server.port, "large-reply");

	send("open", "project.open", { path: gitRepo(join(host.root, "repo")) });
	const project = (await reply("open")).result as Project;
	send("list", "workspace.list", { projectId: project.id, includeDiffStats: false });
	const [workspace] = (await reply("list")).result as Workspace[];
	if (!workspace) throw new Error("the opened project lists no workspace");
	writeFileSync(join(workspace.worktreePath, "big.txt"), "x".repeat(BIG_FILE_BYTES));

	send("big-1", "fs.readFile", { workspaceId: workspace.id, path: "big.txt" });
	send("big-2", "fs.readFile", { workspaceId: workspace.id, path: "big.txt" });
	send("small", "project.list", {});

	const small = await reply("small");
	await Bun.sleep(100);
	expect(isClosed()).toBe(false);
	for (const id of ["big-1", "big-2"]) {
		const frame = await reply(id);
		expect(frame.ok).toBe(true);
		expect((frame.result as WsResult<"fs.readFile">).content).toHaveLength(BIG_FILE_BYTES);
	}
	expect(small.ok).toBe(true);
	socket.close();
}, 30_000);
