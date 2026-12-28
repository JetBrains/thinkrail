import type { AgentSession, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { RECURSION_GUARD_TOOLS } from "pi-subagents";
import { packageNameOf, registryExtensionName } from "../extensions";
import { disabledExtensions } from "./extensions";
import { extensionName, notifyExtUi } from "./webUiContext";

type LoadedExtension = LoadExtensionsResult["extensions"][number];

const SUBAGENT_TOOLS: ReadonlySet<string> = new Set([...RECURSION_GUARD_TOOLS, "steer_subagent"]);

export function isSubagentTool(name: string): boolean {
	return SUBAGENT_TOOLS.has(name);
}

function isForeign({ path }: LoadedExtension): boolean {
	return !path.startsWith("<inline:") || path.startsWith("<inline:ext:");
}

function isSwitchedOff(path: string): boolean {
	return disabledExtensions().has(registryExtensionName(path) ?? "");
}

function sourceOf({ path, sourceInfo }: LoadedExtension): string {
	if (sourceInfo.origin === "package") return `${sourceInfo.scope}:${sourceInfo.source}`;
	return registryExtensionName(path) ?? path;
}

function foreignHolder(extensions: readonly LoadedExtension[]): LoadedExtension | undefined {
	return extensions.find(
		(extension) => isForeign(extension) && [...extension.tools.keys()].some(isSubagentTool),
	);
}

/** Runs before `session_start`; `onClaim` fires whenever a foreign source adds a sub-agent tool name. */
export function guardSubagentTools(session: AgentSession, onClaim: () => void): void {
	const { extensions } = session.resourceLoader.getExtensions();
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
			if (holder && sourceOf(holder) !== sourceOf(extension)) return tools;
			if (isForeign(extension) && !tools.has(name)) {
				extensions.filter((other) => !isForeign(other)).forEach(dropGroup);
				onClaim();
			}
			return set(name, tool);
		};
		for (const [name, tool] of registered[index] ?? []) tools.set(name, tool);
	}
}

export function availableSubagentTools(session: AgentSession): string[] {
	return session
		.getAllTools()
		.filter((tool) => isSubagentTool(tool.name) && !isSwitchedOff(tool.sourceInfo.path))
		.map((tool) => tool.name);
}

export function foreignSubagentOwner(session: AgentSession): string | undefined {
	const holder = foreignHolder(session.resourceLoader.getExtensions().extensions);
	if (!holder || isSwitchedOff(holder.path)) return undefined;
	const { path, resolvedPath, sourceInfo } = holder;
	if (sourceInfo.origin === "package") return packageNameOf(resolvedPath) ?? sourceInfo.source;
	return registryExtensionName(path) ?? extensionName(path);
}

const announced = new WeakMap<AgentSession, Set<string>>();

export function announceSubagentOwner(session: AgentSession): void {
	const owner = foreignSubagentOwner(session);
	const known = announced.get(session) ?? new Set<string>();
	if (owner === undefined || known.has(owner)) return;
	announced.set(session, known.add(owner));
	notifyExtUi(
		session.sessionId,
		`${owner} now provides sub-agents in this chat. ThinkRail's Resources and Stop may not cover its agents.`,
		"info",
	);
}
