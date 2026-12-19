import { expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "@thinkrail/contracts";
import {
	resolveSubagentCeiling,
	resolveSubagentMaxConcurrent,
	resolveSubagentsEnabled,
} from "./subagentPolicy";

test("workspace subagent overrides take precedence over the global default", () => {
	expect(resolveSubagentsEnabled(true, { subagentsOverride: "off" })).toBe(false);
	expect(resolveSubagentsEnabled(false, { subagentsOverride: "on" })).toBe(true);
});

test("an absent override inherits the global default and an unknown workspace fails closed", () => {
	expect(resolveSubagentsEnabled(true, {})).toBe(true);
	expect(resolveSubagentsEnabled(false, {})).toBe(false);
	expect(resolveSubagentsEnabled(true, undefined)).toBe(false);
});

test("a valid workspace limit overrides the global one; anything else falls back", () => {
	expect(resolveSubagentMaxConcurrent(4, { subagentMaxConcurrentOverride: 9 })).toBe(9);
	expect(resolveSubagentMaxConcurrent(6, {})).toBe(6);
	expect(resolveSubagentMaxConcurrent(6, undefined)).toBe(6);
	expect(resolveSubagentMaxConcurrent(6, { subagentMaxConcurrentOverride: 0 })).toBe(6);
	expect(resolveSubagentMaxConcurrent(6, { subagentMaxConcurrentOverride: 2.5 })).toBe(6);
	expect(resolveSubagentMaxConcurrent(99, {})).toBe(4);
});

test("the ceiling follows global settings and falls back to defaults for invalid values", () => {
	expect(resolveSubagentCeiling(DEFAULT_CONFIG, undefined)).toEqual({
		access: "edit",
		maxDepth: 2,
		backgroundCommands: true,
		peers: true,
		treeTurns: 200,
		treeTurnsMax: 600,
		treeCostUsd: null,
	});
	expect(
		resolveSubagentCeiling(
			{
				...DEFAULT_CONFIG,
				subagentAccess: "read-only",
				subagentMaxDepth: 9,
				subagentTreeTurns: null,
				subagentTreeCostUsd: 3,
			},
			{},
		),
	).toEqual({
		access: "read-only",
		maxDepth: 2,
		backgroundCommands: true,
		peers: true,
		treeTurns: null,
		treeTurnsMax: 600,
		treeCostUsd: 3,
	});
});

test("valid workspace override fields win over global, may raise it, and false turns a budget off", () => {
	const global = { ...DEFAULT_CONFIG, subagentAccess: "read-only" as const, subagentMaxDepth: 1 };
	expect(
		resolveSubagentCeiling(global, {
			subagentCeilingOverride: {
				access: "edit",
				maxDepth: 4,
				backgroundCommands: false,
				peers: false,
				treeTurns: false,
				treeCostUsd: 12,
			},
		}),
	).toEqual({
		access: "edit",
		maxDepth: 4,
		backgroundCommands: false,
		peers: false,
		treeTurns: null,
		treeTurnsMax: 600,
		treeCostUsd: 12,
	});
	const invalid = JSON.parse('{"access":"isolated","maxDepth":0,"treeTurns":null}');
	expect(resolveSubagentCeiling(global, { subagentCeilingOverride: invalid })).toMatchObject({
		access: "read-only",
		maxDepth: 1,
		treeTurns: 200,
	});
});

test("the tree budget's maximum is global and never below a workspace's raised budget", () => {
	const global = { ...DEFAULT_CONFIG, subagentTreeTurns: 100, subagentTreeTurnsMax: 300 };
	expect(resolveSubagentCeiling(global, undefined)).toMatchObject({
		treeTurns: 100,
		treeTurnsMax: 300,
	});
	expect(
		resolveSubagentCeiling(global, { subagentCeilingOverride: { treeTurns: 900 } }),
	).toMatchObject({ treeTurns: 900, treeTurnsMax: 900 });
	expect(resolveSubagentCeiling({ ...global, subagentTreeTurnsMax: 0 }, undefined)).toMatchObject({
		treeTurnsMax: 600,
	});
});

test("verify is a ceiling of its own, globally and as a workspace override", () => {
	const verify = { ...DEFAULT_CONFIG, subagentAccess: "verify" as const };
	expect(resolveSubagentCeiling(verify, undefined).access).toBe("verify");
	expect(
		resolveSubagentCeiling(DEFAULT_CONFIG, { subagentCeilingOverride: { access: "verify" } })
			.access,
	).toBe("verify");
	expect(
		resolveSubagentCeiling(verify, { subagentCeilingOverride: { access: "read-only" } }).access,
	).toBe("read-only");
});
