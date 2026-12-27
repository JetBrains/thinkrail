import { expect, onTestFinished, spyOn, test } from "bun:test";
import type { FileNode } from "@thinkrail/contracts";
import * as git from "../git";
import { markIgnoredNodes } from "./directoryIgnores";

function listing(dir: string, size: number): FileNode[] {
	return Array.from({ length: size }, (_, i) => ({
		path: `${dir}/${i}`,
		name: String(i),
		kind: "file",
	}));
}

for (const first of ["large", "small"]) {
	test(`a small listing can finish while wide siblings share a pending Git check (${first} first)`, async () => {
		const wide = Promise.withResolvers<Set<string>>();
		const calls = spyOn(git, "ignoredPaths").mockImplementation(async (_, paths) =>
			paths.includes("wide/0") ? wide.promise : new Set(["small/0"]),
		);
		onTestFinished(() => {
			calls.mockRestore();
		});
		const small = listing("small", 1);
		const large = listing("wide", 3000);
		const order = first === "large" ? [large, small] : [small, large];
		const reads = [...order, listing("also-wide", 513), listing("also-small", 512)].map((nodes) =>
			markIgnoredNodes("repo", nodes),
		);
		const early = await reads[order.indexOf(small)];
		expect(early?.[0]?.gitignored).toBe(true);
		wide.resolve(new Set(["also-wide/0"]));
		const results = await Promise.all(reads);
		expect(results[2]?.[0]?.gitignored).toBe(true);
		expect(results[3]?.[0]?.gitignored).toBeUndefined();
		expect(calls.mock.calls.map(([, paths]) => paths.length).sort((a, b) => a - b)).toEqual([
			513, 3513,
		]);
	});
}

test("concurrent listings stay within the recovery limit and keep the overflow", async () => {
	const calls = spyOn(git, "ignoredPaths").mockImplementation(async (_, paths) => new Set(paths));
	onTestFinished(() => {
		calls.mockRestore();
	});
	const count = git.MAX_IGNORE_DIRECTORIES + 1;
	const results = await Promise.all(
		Array.from({ length: count }, (_, i) => markIgnoredNodes("repo", listing(String(i), 1))),
	);
	expect(calls.mock.calls.map(([, paths]) => paths.length)).toEqual([
		git.MAX_IGNORE_DIRECTORIES,
		1,
	]);
	expect(results.every((nodes) => nodes[0]?.gitignored)).toBe(true);
});

test("a full group rolls over without splitting a listing or repeating identical paths", async () => {
	const calls = spyOn(git, "ignoredPaths").mockImplementation(async (_, paths) => new Set(paths));
	onTestFinished(() => {
		calls.mockRestore();
	});
	const one = listing("a", 1500);
	const reads = [one, one, listing("b", 2596), listing("c", 600)];
	const results = await Promise.all(reads.map((nodes) => markIgnoredNodes("repo", nodes)));
	expect(calls.mock.calls.map(([, paths]) => paths.length)).toEqual([4096, 600]);
	expect(results.map((nodes) => nodes.filter((n) => n.gitignored).length)).toEqual([
		1500, 1500, 2596, 600,
	]);
});
