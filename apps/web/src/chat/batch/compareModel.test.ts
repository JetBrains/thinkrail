import { describe, expect, test } from "bun:test";
import type { SubagentBatch, SubagentBatchMember } from "@thinkrail/contracts";
import {
	canApply,
	fileMatrix,
	leadingCandidate,
	likelyEnvironment,
	rankCandidates,
} from "./compareModel";

function member(label: string, overrides: Partial<SubagentBatchMember> = {}): SubagentBatchMember {
	return {
		label,
		roleName: "worker",
		status: "completed",
		checks: [],
		isolated: { state: "ready", baseTree: "b", headTree: `h${label}`, files: 1 },
		...overrides,
	};
}

function batch(
	members: SubagentBatchMember[],
	overrides: Partial<SubagentBatch> = {},
): SubagentBatch {
	return {
		id: "b_000000000001",
		kind: "best-of",
		workspaceId: "w",
		sessionId: "s",
		task: "t",
		agent: "worker",
		state: "settled",
		blind: true,
		checks: ["test", "lint"],
		members,
		createdAt: 1,
		...overrides,
	};
}

const passed = (command: string) => ({ command, state: "passed" as const });
const failed = (command: string) => ({ command, state: "failed" as const });

describe("ranking", () => {
	test("more checks passed first, then finished before stopped or failed, then by label", () => {
		const ranked = rankCandidates(
			batch([
				member("A", { status: "aborted", checks: [passed("test"), passed("lint")] }),
				member("B", { checks: [passed("test"), failed("lint")] }),
				member("C", { status: "error", checks: [passed("test"), failed("lint")] }),
				member("D", { checks: [passed("test"), passed("lint")] }),
			]),
		);
		expect(ranked).toEqual(["D", "A", "B", "C"]);
	});

	test("ties keep label order; the leader needs a settled batch and changes", () => {
		const settled = batch([member("A"), member("B")]);
		expect(rankCandidates(settled)).toEqual(["A", "B"]);
		expect(leadingCandidate(settled)).toBe("A");
		expect(leadingCandidate(batch([member("A"), member("B", { status: "running" })]))).toBe(
			undefined,
		);
		expect(
			leadingCandidate(
				batch([member("A", { isolated: { state: "ready", files: 0 } }), member("B")]),
			),
		).toBeUndefined();
		expect(
			leadingCandidate(batch([member("A"), member("B")], { state: "applied" })),
		).toBeUndefined();
	});
});

test("the file matrix lists every changed file, shared ones first", () => {
	const rows = fileMatrix(
		batch([
			member("A", {
				changes: [
					{ path: "src/a.ts", status: "modified", added: 2, removed: 1 },
					{ path: "src/only-a.ts", status: "added", added: 9, removed: 0 },
				],
			}),
			member("B", { changes: [{ path: "src/a.ts", status: "modified", added: 5, removed: 0 }] }),
		]),
	);
	expect(rows.map((row) => [row.path, row.count, Object.keys(row.changes)])).toEqual([
		["src/a.ts", 2, ["A", "B"]],
		["src/only-a.ts", 1, ["A"]],
	]);
	expect(rows[0]?.changes.B?.added).toBe(5);
});

test("a check every candidate failed the same way is likely the environment", () => {
	const flagged = likelyEnvironment(
		batch([
			member("A", { checks: [failed("test"), passed("lint")] }),
			member("B", { checks: [failed("test"), failed("lint")] }),
			member("C", { checks: [failed("test"), { command: "lint", state: "timeout" }] }),
		]),
	);
	expect([...flagged]).toEqual(["test"]);
	expect(likelyEnvironment(batch([member("A", { checks: [failed("test")] })])).size).toBe(0);
	expect(
		likelyEnvironment(
			batch([
				member("A", { checks: [failed("test")] }),
				member("B", { checks: [{ command: "test", state: "running" }] }),
			]),
		).size,
	).toBe(0);
	expect([
		...likelyEnvironment(
			batch([
				member("A", { checks: [{ command: "test", state: "timeout" }] }),
				member("B", { checks: [{ command: "test", state: "timeout" }] }),
			]),
		),
	]).toEqual(["test"]);
});

test("a winner applies only from a settled batch with changes, a conflict may be retried", () => {
	const settled = batch([member("A"), member("B", { isolated: { state: "conflict", files: 2 } })]);
	expect(canApply(settled, settled.members[0] as SubagentBatchMember)).toBe(true);
	expect(canApply(settled, settled.members[1] as SubagentBatchMember)).toBe(true);
	const live = batch([member("A"), member("B", { status: "running" })], { state: "running" });
	expect(canApply(live, live.members[0] as SubagentBatchMember)).toBe(false);
	const applied = batch([member("A", { isolated: { state: "applied", files: 1 } })], {
		state: "applied",
	});
	expect(canApply(applied, applied.members[0] as SubagentBatchMember)).toBe(false);
});
