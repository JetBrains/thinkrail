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
		treeTurns: 200,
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
		treeTurns: null,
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
				treeTurns: false,
				treeCostUsd: 12,
			},
		}),
	).toEqual({
		access: "edit",
		maxDepth: 4,
		backgroundCommands: false,
		treeTurns: null,
		treeCostUsd: 12,
	});
	const invalid = JSON.parse('{"access":"isolated","maxDepth":0,"treeTurns":null}');
	expect(resolveSubagentCeiling(global, { subagentCeilingOverride: invalid })).toMatchObject({
		access: "read-only",
		maxDepth: 1,
		treeTurns: 200,
	});
});
