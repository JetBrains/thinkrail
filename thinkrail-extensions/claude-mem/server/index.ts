import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ServerExtension } from "@thinkrail/extension-sdk/server";
import { Type } from "typebox";
import { ClaudeMemClient, type ClaudeMemClientOptions } from "./client";

export interface ClaudeMemFactoryOptions extends ClaudeMemClientOptions {
	enabled: boolean;
	allowSave: boolean;
}

function asJsonText(value: unknown): string {
	return JSON.stringify(value, null, 2);
}

export function createClaudeMemExtension(
	optionsOrFactory: ClaudeMemFactoryOptions | (() => ClaudeMemFactoryOptions),
): ServerExtension["extensions"][number] {
	return (pi: ExtensionAPI) => {
		const options = typeof optionsOrFactory === "function" ? optionsOrFactory() : optionsOrFactory;
		if (!options.enabled) {
			return;
		}
		const client = new ClaudeMemClient({
			...options,
			project: options.project,
			token: options.token ?? process.env.CLAUDE_MEM_TOKEN,
			allowSave: options.allowSave,
		});

		pi.registerTool({
			name: "claude_mem_search",
			label: "Claude-Mem Search",
			description: "Search project-scoped persistent memory in local Claude-Mem (:37777).",
			parameters: Type.Object({
				query: Type.String(),
				obsType: Type.Optional(Type.String()),
				resultType: Type.Optional(Type.String()),
				limit: Type.Optional(Type.Number()),
				semantic: Type.Optional(Type.Boolean()),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const projectArg = { workspaceDir: ctx.cwd };
				const res = params.semantic
					? await client.semanticSearch({
							query: params.query,
							obsType: params.obsType,
							limit: params.limit,
							...projectArg,
						})
					: await client.search({
							query: params.query,
							obsType: params.obsType,
							resultType: params.resultType,
							limit: params.limit,
							...projectArg,
						});
				return {
					content: [{ type: "text", text: asJsonText(res) }],
					details: res,
					isError: !res.ok,
				};
			},
		});

		pi.registerTool({
			name: "claude_mem_timeline",
			label: "Claude-Mem Timeline",
			description: "Fetch chronological Claude-Mem context around an anchor ID or query (XOR).",
			parameters: Type.Object({
				anchor: Type.Optional(Type.Union([Type.String(), Type.Number()])),
				query: Type.Optional(Type.String()),
				depthBefore: Type.Optional(Type.Number()),
				depthAfter: Type.Optional(Type.Number()),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const res = await client.timeline({
					anchor: params.anchor,
					query: params.query,
					depthBefore: params.depthBefore,
					depthAfter: params.depthAfter,
					workspaceDir: ctx.cwd,
				});
				return {
					content: [{ type: "text", text: asJsonText(res) }],
					details: res,
					isError: !res.ok,
				};
			},
		});

		pi.registerTool({
			name: "claude_mem_observations",
			label: "Claude-Mem Observations",
			description: "Fetch full Claude-Mem observation records by ID (with countAccess: false).",
			parameters: Type.Object({
				ids: Type.Array(Type.Union([Type.String(), Type.Number()])),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const res = await client.getObservationsBatch({
					ids: params.ids,
					workspaceDir: ctx.cwd,
				});
				return {
					content: [{ type: "text", text: asJsonText(res) }],
					details: res,
					isError: !res.ok,
				};
			},
		});

		pi.registerTool({
			name: "claude_mem_save",
			label: "Claude-Mem Save",
			description: "Save a redacted observation to Claude-Mem (requires allowSave=true).",
			parameters: Type.Object({
				text: Type.String(),
				title: Type.Optional(Type.String()),
			}),
			async execute(_id, params, _signal, _onUpdate, ctx) {
				const res = await client.saveMemory({
					text: params.text,
					title: params.title,
					workspaceDir: ctx.cwd,
					cwd: ctx.cwd,
				});
				return {
					content: [{ type: "text", text: asJsonText(res) }],
					details: res,
					isError: !res.ok,
				};
			},
		});
	};
}

export default {
	name: "claude-mem",
	title: "Claude-Mem",
	description:
		"Opt-in persistent cross-session memory via local Claude-Mem (:37777) or MCP presets (disabled by default).",
	extensions: [],
	settings: {
		enabled: {
			type: "boolean",
			default: false,
			title: "Enable Claude-Mem recall",
			description:
				"Opt in to connecting to local Claude-Mem (:37777) and registering memory tools.",
		},
		allowSave: {
			type: "boolean",
			default: false,
			title: "Allow saving memories",
			description: "Opt in to writing redacted observations to the local Claude-Mem worker.",
		},
	},
	sessionExtensions: (session) => [
		createClaudeMemExtension(() => ({
			enabled: session.setting("enabled"),
			allowSave: session.setting("allowSave"),
		})),
	],
	skillPackages: [".."],
} satisfies ServerExtension;
