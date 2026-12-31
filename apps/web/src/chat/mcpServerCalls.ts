import {
	assistantToolCallsAreExecutable,
	type McpServerResourceSummary,
} from "@thinkrail/contracts";
import type { ToolStatus } from "@thinkrail/extension-api/web";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { nullProto } from "@/lib";
import { EMPTY_RUNTIME, useAppStore } from "@/store";
import type { McpUsage } from "./resources";
import { MCP_TOOL_PREFIX, mcpText, readMcpToolDetails } from "./tools/mcp/mcpResult";
import type { ChatTurn, ToolResultState } from "./types";

const MCP_RESOURCE_TOOLS: ReadonlySet<string> = new Set([
	"list_mcp_resources",
	"list_mcp_resource_templates",
	"read_mcp_resource",
]);

export interface McpServerCall {
	turnId: string;
	toolCallId: string;
	toolName: string;
	tool: string;
	args: Record<string, unknown>;
	result: ToolResultState | undefined;
	dead: boolean;
	streaming: boolean;
	at: number;
}

const PI_TOOL_NAME_LIMIT = 64;
const PI_HASHED_TAIL = /_[0-9a-f]{8}$/;

function piToolPrefix(server: string): string {
	return `${MCP_TOOL_PREFIX}${server.replace(/[^A-Za-z0-9_]/g, "_")}__`;
}

function ownerByToolName(
	toolName: string,
	servers: readonly string[],
): { server: string; tool: string } | null {
	const hashed = toolName.length === PI_TOOL_NAME_LIMIT && PI_HASHED_TAIL.test(toolName);
	const head = hashed ? toolName.slice(0, -9) : toolName;
	const owners = servers
		.map((server) => ({ server, prefix: piToolPrefix(server) }))
		.filter(({ prefix }) => head.startsWith(prefix) || (hashed && prefix.startsWith(head)));
	const [owner] = owners;
	if (!owner || owners.length > 1) return null;
	return {
		server: owner.server,
		tool: head.startsWith(owner.prefix) ? toolName.slice(owner.prefix.length) : toolName,
	};
}

function callServer(
	toolName: string,
	args: Record<string, unknown>,
	result: unknown,
	servers: readonly string[],
): { server: string; tool: string } | null {
	if (toolName.startsWith(MCP_TOOL_PREFIX)) {
		const details = readMcpToolDetails(result);
		return details?.server
			? { server: details.server, tool: details.tool }
			: ownerByToolName(toolName, servers);
	}
	if (!MCP_RESOURCE_TOOLS.has(toolName)) return null;
	const server =
		typeof args.server === "string" ? args.server : (readMcpToolDetails(result)?.server ?? "");
	return { server, tool: toolName };
}

function forEachMcpCall(
	turns: readonly ChatTurn[],
	toolResults: Readonly<Record<string, ToolResultState>>,
	servers: readonly string[],
	visit: (server: string, call: McpServerCall) => void,
): void {
	for (const turn of turns) {
		if (turn.kind !== "assistant") continue;
		const { message } = turn;
		const dead = !assistantToolCallsAreExecutable(message.stopReason);
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			const result = toolResults[block.id];
			const owner = callServer(block.name, block.arguments, result?.raw, servers);
			if (!owner) continue;
			visit(owner.server, {
				turnId: turn.id,
				toolCallId: block.id,
				toolName: block.name,
				tool: owner.tool,
				args: block.arguments,
				result,
				dead,
				streaming: turn.streaming,
				at: message.timestamp,
			});
		}
	}
}

export function mcpCallStatus(call: McpServerCall): ToolStatus {
	return call.result?.status ?? (call.dead ? "error" : "running");
}

export function mcpCallError(call: McpServerCall): string | null {
	if (mcpCallStatus(call) !== "error") return null;
	const text = call.result ? mcpText(call.result.raw) : "";
	return (
		text
			.split("\n")
			.map((line) => line.trim())
			.find(Boolean) ?? null
	);
}

export interface McpCallsSummary {
	calls: number;
	failed: number;
	toolsUsed: number;
}

export function mcpCallsSummary(calls: readonly McpServerCall[]): McpCallsSummary {
	const tools = new Set(
		calls.filter((call) => call.toolName.startsWith(MCP_TOOL_PREFIX)).map((call) => call.toolName),
	);
	return {
		calls: calls.length,
		failed: calls.filter((call) => mcpCallStatus(call) === "error").length,
		toolsUsed: tools.size,
	};
}

export function mcpServerCalls(
	turns: readonly ChatTurn[],
	toolResults: Readonly<Record<string, ToolResultState>>,
	server: string,
	servers: readonly string[],
): McpServerCall[] {
	const calls: McpServerCall[] = [];
	forEachMcpCall(turns, toolResults, servers, (owner, call) => {
		if (owner === server) calls.push(call);
	});
	return calls.reverse();
}

export function mcpServerUsage(
	turns: readonly ChatTurn[],
	toolResults: Readonly<Record<string, ToolResultState>>,
	servers: readonly string[],
): Record<string, McpUsage> {
	const usage = nullProto<Record<string, McpUsage>>();
	forEachMcpCall(turns, toolResults, servers, (server, call) => {
		if (!servers.includes(server)) return;
		const failed = mcpCallStatus(call) === "error";
		const current = usage[server];
		usage[server] = {
			calls: (current?.calls ?? 0) + 1,
			failed: (current?.failed ?? 0) + (failed ? 1 : 0),
			lastAt: Math.max(current?.lastAt ?? 0, call.at),
		};
	});
	return usage;
}

export function useMcpServerUsage(
	sessionId: string,
	servers: readonly McpServerResourceSummary[] | null | undefined,
): Record<string, McpUsage> | undefined {
	const { turns, toolResults } = useAppStore(
		useShallow((state) => {
			const runtime = state.sessions[sessionId] ?? EMPTY_RUNTIME;
			return { turns: runtime.turns, toolResults: runtime.toolResults };
		}),
	);
	return useMemo(
		() =>
			servers
				? mcpServerUsage(
						turns,
						toolResults,
						servers.map((server) => server.name),
					)
				: undefined,
		[turns, toolResults, servers],
	);
}
