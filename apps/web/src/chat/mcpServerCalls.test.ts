import { expect, test } from "bun:test";
import type { AssistantMessage } from "@thinkrail/contracts";
import {
	mcpCallError,
	mcpCallStatus,
	mcpCallsSummary,
	mcpServerCalls,
	mcpServerUsage,
} from "./mcpServerCalls";
import type { ChatTurn, ToolResultState } from "./types";

type Call = { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

function assistant(
	id: string,
	calls: Call[],
	timestamp: number,
	stopReason: AssistantMessage["stopReason"] = "toolUse",
): ChatTurn {
	return {
		kind: "assistant",
		id,
		streaming: false,
		message: { role: "assistant", content: calls, stopReason, timestamp },
	} as unknown as ChatTurn;
}

const call = (id: string, name: string, args: Record<string, unknown> = {}): Call => ({
	type: "toolCall",
	id,
	name,
	arguments: args,
});

const done = (details: Record<string, unknown>): ToolResultState => ({
	status: "done",
	raw: { content: [{ type: "text", text: "ok" }], details },
});

test("lists one server's tool and resource calls from this chat, newest first", () => {
	const turns: ChatTurn[] = [
		{ kind: "user", id: "u1", message: { role: "user", content: "hi", timestamp: 1 } } as ChatTurn,
		assistant(
			"a1",
			[
				call("c1", "mcp__github__search_issues", { q: "bug" }),
				call("c2", "mcp__docs__lookup"),
				call("c3", "bash", { command: "ls" }),
			],
			100,
		),
		assistant(
			"a2",
			[
				call("c4", "read_mcp_resource", { server: "github", uri: "repo://x" }),
				call("c5", "list_mcp_resources"),
				call("c6", "mcp__gh_hash__get_pull"),
			],
			200,
		),
	];
	const results = {
		c1: done({ server: "github", tool: "search_issues" }),
		c5: done({ server: "", tool: "list_mcp_resources" }),
		c6: done({ server: "github", tool: "get_pull" }),
	};
	const servers = ["github", "docs"];
	const calls = mcpServerCalls(turns, results, "github", servers);
	expect(calls.map((item) => [item.toolCallId, item.tool, item.at])).toEqual([
		["c6", "get_pull", 200],
		["c4", "read_mcp_resource", 200],
		["c1", "search_issues", 100],
	]);
	expect(calls[2]?.result?.status).toBe("done");
	expect(calls[1]?.result).toBeUndefined();
	expect(mcpServerCalls(turns, results, "docs", servers).map((item) => item.tool)).toEqual([
		"lookup",
	]);
	expect(mcpServerCalls(turns, results, "absent", servers)).toEqual([]);
});

test("a call the turn can no longer execute is marked dead, a failure without text has no error line", () => {
	const turns = [assistant("a1", [call("c1", "mcp__github__search")], 5, "aborted")];
	const [dead] = mcpServerCalls(turns, {}, "github", ["github"]);
	expect(dead?.dead).toBe(true);
	expect(dead?.turnId).toBe("a1");
	expect(dead && mcpCallStatus(dead)).toBe("error");
	expect(dead && mcpCallError(dead)).toBeNull();
});

test("a call without result details belongs to the one known server whose pi tool-name prefix it carries", () => {
	const longServer = "company-internal-knowledge-base-with-a-very-long-name";
	const longFull = `mcp__${longServer.replace(/-/g, "_")}__search_everything`;
	const hashed = `${longFull.slice(0, 55)}_0123abcd`;
	const turns = [
		assistant(
			"a1",
			[
				call("pending", "mcp__my_server__lookup"),
				call("thrown", "mcp__my_server__fetch"),
				call("ambiguous", "mcp__a__b__lookup"),
				call("plain", "mcp__a__tool"),
				call("named", "mcp__a__b__other"),
				call("hashed", hashed),
			],
			10,
		),
	];
	const results = {
		thrown: { status: "error" as const, raw: { content: [], details: {} } },
		named: done({ server: "a", tool: "b__other" }),
	};
	const servers = ["my-server", "a", "a__b", longServer];
	const owned = (server: string, known = servers) =>
		mcpServerCalls(turns, results, server, known).map((item) => [item.toolCallId, item.tool]);
	expect(hashed).toHaveLength(64);
	expect(owned("my-server")).toEqual([
		["thrown", "fetch"],
		["pending", "lookup"],
	]);
	expect(owned("a")).toEqual([
		["named", "b__other"],
		["plain", "tool"],
	]);
	expect(owned("a__b")).toEqual([]);
	expect(owned("a__b", ["a__b"])).toEqual([["ambiguous", "lookup"]]);
	expect(owned(longServer)).toEqual([["hashed", hashed]]);
	expect(owned("my-server", ["my-server", "my_server"])).toEqual([]);
});

test("usage tallies each known server's calls, failures and last call time in one pass", () => {
	const turns = [
		assistant("a1", [call("c1", "mcp__github__search"), call("c2", "mcp__docs__lookup")], 100),
		assistant("a2", [call("c3", "mcp__github__get_pull")], 300, "aborted"),
		assistant("a3", [call("c4", "read_mcp_resource", { server: "gone" })], 400),
	];
	const failed: ToolResultState = { status: "error", raw: { content: [], details: {} } };
	const usage = mcpServerUsage(turns, { c1: failed, c2: done({}) }, ["github", "docs", "idle"]);
	expect(usage).toEqual({
		github: { calls: 2, failed: 2, lastAt: 300 },
		docs: { calls: 1, failed: 0, lastAt: 100 },
	});
});

test("usage keeps only its own entries, so a server named like an object property has none", () => {
	const usage = mcpServerUsage([], {}, ["constructor", "__proto__", "toString"]);
	expect(Object.hasOwn(usage, "constructor")).toBe(false);
	expect(usage.constructor).toBeUndefined();
	expect(usage.toString).toBeUndefined();
});

test("the tools-used tally counts one wire tool once, whatever display name its details give", () => {
	const turns = [
		assistant(
			"a1",
			[call("c1", "mcp__my_server__search_issues"), call("c2", "mcp__my_server__search_issues")],
			10,
		),
	];
	const calls = mcpServerCalls(
		turns,
		{ c1: done({ server: "my-server", tool: "search-issues" }) },
		"my-server",
		["my-server"],
	);
	expect(calls.map((item) => item.tool).sort()).toEqual(["search-issues", "search_issues"]);
	expect(mcpCallsSummary(calls)).toEqual({ calls: 2, failed: 0, toolsUsed: 1 });
});
