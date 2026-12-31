import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Workspace, WorkspaceFsChangedPayload } from "@thinkrail/contracts";
import { nudgeBaseRefWorkspaces, setFsNudgePublisher } from "./fsNudge";
import { makeDataDir, removeDataDir } from "./testFixtures";

let dataDir: string;

function ws(id: string, projectId: string, extra: Partial<Workspace>): Workspace {
	return {
		id,
		projectId,
		name: id,
		branch: id,
		worktreePath: `/tmp/${id}`,
		baseBranch: "main",
		...extra,
	};
}

beforeEach(() => {
	dataDir = makeDataDir("trpi-fsnudge-test-");
	writeFileSync(
		join(dataDir, "workspaces.json"),
		JSON.stringify([
			ws("w-base", "p1", { baseBranch: "origin/main" }),
			ws("w-repointed", "p1", { baseBranch: "main", diffBase: "origin/main" }),
			ws("w-away", "p1", { baseBranch: "origin/main", diffBase: "release" }),
			ws("w-other-ref", "p1", {}),
			ws("w-other-project", "p2", { baseBranch: "origin/main" }),
		]),
	);
});

afterEach(() => {
	setFsNudgePublisher(null);
	removeDataDir(dataDir);
});

test("nudges exactly the project's workspaces whose diff base is the moved ref, as pathless frames", () => {
	const frames: WorkspaceFsChangedPayload[] = [];
	setFsNudgePublisher((payload) => frames.push(payload));

	nudgeBaseRefWorkspaces("p1", "origin/main");

	expect(frames).toEqual([
		{ workspaceId: "w-base", paths: [], truncated: false, skillChange: "none" },
		{ workspaceId: "w-repointed", paths: [], truncated: false, skillChange: "none" },
	]);
});

test("without an installed publisher the nudge is a silent no-op (unit-test / teardown state)", () => {
	setFsNudgePublisher(null);
	expect(() => nudgeBaseRefWorkspaces("p1", "origin/main")).not.toThrow();
});
