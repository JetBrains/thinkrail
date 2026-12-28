import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type {
	AgentSession,
	ExtensionFactory,
	LoadExtensionsResult,
} from "@earendil-works/pi-coding-agent";
import {
	ANSWER_SUBAGENT_TOOL,
	APPLY_CHANGES_TOOL,
	DELEGATE_PARALLEL_TOOL,
	RECURSION_GUARD_TOOLS,
} from "pi-subagents";
import { packageNameOf, registryExtensionName } from "../extensions";
import { disabledExtensions } from "./extensions";
import { extensionName, notifyExtUi } from "./webUiContext";

type LoadedExtension = LoadExtensionsResult["extensions"][number];

const SUBAGENT_TOOLS: ReadonlySet<string> = new Set([
	...RECURSION_GUARD_TOOLS,
	ANSWER_SUBAGENT_TOOL,
	APPLY_CHANGES_TOOL,
	DELEGATE_PARALLEL_TOOL,
	"steer_subagent",
]);

export function isSubagentTool(name: string): boolean {
	return SUBAGENT_TOOLS.has(name);
}

function isForeign({ path }: { path: string }): boolean {
	return !path.startsWith("<inline:") || path.startsWith("<inline:ext:");
}

function isSwitchedOff(path: string): boolean {
	return disabledExtensions().has(registryExtensionName(path) ?? "");
}

function declaresExtension(folder: string, file: string): boolean {
	try {
		const manifest: { pi?: { extensions?: unknown } } | null = JSON.parse(
			readFileSync(join(folder, "package.json"), "utf8"),
		);
		const entries = manifest?.pi?.extensions;
		return (
			Array.isArray(entries) &&
			entries.some((entry) => typeof entry === "string" && resolve(folder, entry) === file)
		);
	} catch {
		return false;
	}
}

function declaringFolder(file: string): string | undefined {
	for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
		if (declaresExtension(folder, file)) return folder;
	}
	return undefined;
}

interface ToolSource {
	key: string;
	name: string;
}

const sources = new WeakMap<LoadedExtension, ToolSource>();

function describeSource({ path, resolvedPath, sourceInfo }: LoadedExtension): ToolSource {
	if (sourceInfo.origin === "package") {
		return {
			key: `${sourceInfo.scope}:${sourceInfo.source}`,
			name: packageNameOf(resolvedPath) ?? sourceInfo.source,
		};
	}
	const registryName = registryExtensionName(path);
	if (registryName !== undefined) return { key: registryName, name: registryName };
	const folder = path.startsWith("<") ? undefined : declaringFolder(resolvedPath);
	if (folder === undefined) return { key: path, name: extensionName(path) };
	return { key: folder, name: packageNameOf(join(folder, "package.json")) ?? basename(folder) };
}

function sourceOf(extension: LoadedExtension): ToolSource {
	const source = sources.get(extension) ?? describeSource(extension);
	sources.set(extension, source);
	return source;
}

function foreignHolder(extensions: readonly LoadedExtension[]): LoadedExtension | undefined {
	return extensions.find(
		(extension) => isForeign(extension) && [...extension.tools.keys()].some(isSubagentTool),
	);
}

/** The foreign owner each session's active tools were last set for. */
const servedOwner = new WeakMap<AgentSession, string>();
/** Active sub-agent tools the switch took away, so that it can give back ones their owner activated itself. */
const hiddenTools = new WeakMap<AgentSession, string[]>();

function workingHolder(session: AgentSession): LoadedExtension | undefined {
	const holder = foreignHolder(session.resourceLoader.getExtensions().extensions);
	return holder && !isSwitchedOff(holder.path) ? holder : undefined;
}

function workingOwnerKey(session: AgentSession): string | undefined {
	const holder = workingHolder(session);
	return holder && sourceOf(holder).key;
}

export function subagentOwnerChanged(session: AgentSession): boolean {
	return servedOwner.get(session) !== workingOwnerKey(session);
}

/** Runs before `session_start`; `onClaim` fires whenever a foreign source adds a sub-agent tool name. */
export function guardSubagentTools(session: AgentSession, onClaim: () => void): void {
	const { extensions, runtime } = session.resourceLoader.getExtensions();
	const registered = extensions.map(({ tools }) =>
		[...tools].filter(([name]) => isSubagentTool(name)),
	);
	const dropGroup = ({ tools }: LoadedExtension) => {
		for (const name of SUBAGENT_TOOLS) tools.delete(name);
	};
	extensions.forEach(dropGroup);
	for (const [index, extension] of extensions.entries()) {
		const { tools } = extension;
		const set = tools.set.bind(tools);
		tools.set = (name, tool) => {
			if (!isSubagentTool(name)) return set(name, tool);
			const holder = foreignHolder(extensions);
			if (holder && sourceOf(holder).key !== sourceOf(extension).key) return tools;
			if (isForeign(extension) && !tools.has(name)) {
				extensions.filter((other) => !isForeign(other)).forEach(dropGroup);
				if (servedOwner.get(session) !== sourceOf(extension).key) {
					hiddenTools.delete(session);
					// pi carries an active name over to a new tool, on a reload only once it is registered.
					set(name, tool);
					runtime.refreshTools();
					tools.delete(name);
					runtime.refreshTools();
				}
				onClaim();
			}
			return set(name, tool);
		};
		for (const [name, tool] of registered[index] ?? []) tools.set(name, tool);
	}
	if (foreignHolder(extensions)) runtime.refreshTools();
}

/** The sub-agent tools to keep active: those active by default plus those their owner activated. */
export function offeredSubagentTools(session: AgentSession, enabled: boolean): string[] {
	const owner = workingOwnerKey(session);
	if (owner === undefined) servedOwner.delete(session);
	else servedOwner.set(session, owner);
	const activated = new Set([
		...session.getActiveToolNames().filter(isSubagentTool),
		...(hiddenTools.get(session) ?? []),
	]);
	if (!enabled) {
		hiddenTools.set(session, [...activated]);
		return [];
	}
	hiddenTools.delete(session);
	return session
		.getAllTools()
		.filter(
			(tool) =>
				isSubagentTool(tool.name) &&
				!isSwitchedOff(tool.sourceInfo.path) &&
				(tool.exposure === "direct" || tool.exposure === "model-only") &&
				(activated.has(tool.name) || session.getToolDefinition(tool.name)?.defaultActive !== false),
		)
		.map((tool) => tool.name);
}

/** pi keeps `deferred` and `codemode` tools callable from other tools while they are inactive. */
export function subagentSwitchGuard(isEnabled: () => boolean): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", ({ toolName }) => {
			if (!isSubagentTool(toolName) || isEnabled()) return undefined;
			const tool = pi.getAllTools().find(({ name }) => name === toolName);
			if (!tool || !isForeign(tool.sourceInfo)) return undefined;
			return { block: true, reason: "Subagents are turned off in ThinkRail's settings." };
		});
	};
}

export function foreignSubagentOwner(session: AgentSession): string | undefined {
	const holder = workingHolder(session);
	return holder && sourceOf(holder).name;
}

const announced = new WeakMap<AgentSession, Set<string>>();

export function announceSubagentOwner(session: AgentSession): void {
	const owner = foreignSubagentOwner(session);
	const known = announced.get(session) ?? new Set<string>();
	if (owner === undefined || known.has(owner)) return;
	announced.set(session, known.add(owner));
	notifyExtUi(
		session.sessionId,
		`${owner} now provides subagents in this chat. ThinkRail's Resources and Stop may not cover its agents.`,
		"info",
	);
}
