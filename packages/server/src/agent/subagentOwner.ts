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
type RegisteredTool = Parameters<LoadedExtension["tools"]["set"]>[1];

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

const switchedOffSessions = new WeakSet<AgentSession>();
const unavailableTools = new WeakMap<AgentSession, ReadonlySet<string>>();
const activationSources = new WeakMap<AgentSession, Map<string, string>>();

export function isWithheldSubagentTool(
	session: AgentSession,
	name: string,
	{ path }: { path: string },
): boolean {
	if (!isSubagentTool(name)) return false;
	if (switchedOffSessions.has(session) || isSwitchedOff(path)) return true;
	return !isForeign({ path }) && (unavailableTools.get(session)?.has(name) ?? false);
}

export function setSubagentToolsEnabled(
	session: AgentSession,
	enabled: boolean,
	unavailable: readonly string[] = [],
): void {
	unavailableTools.set(session, new Set(unavailable));
	if (enabled) switchedOffSessions.delete(session);
	else switchedOffSessions.add(session);
	session.setActiveToolsByName(session.getActiveToolNames());
}

/** pi's active set stays what the extensions chose: the host only hides declarations and blocks foreign calls. */
function withholdable(
	session: AgentSession,
	{ definition, sourceInfo }: RegisteredTool,
	isEnabled: () => boolean,
): RegisteredTool {
	const { name } = definition;
	return {
		sourceInfo,
		definition: {
			...definition,
			prepareLoadout: (loadout) =>
				isWithheldSubagentTool(session, name, sourceInfo)
					? { hiddenDeclarations: [name] }
					: definition.prepareLoadout?.(loadout),
			execute: async (...args) => {
				if (isForeign(sourceInfo)) {
					if (isSwitchedOff(sourceInfo.path))
						throw new Error("This extension is turned off in ThinkRail's settings.");
					if (!isEnabled()) throw new Error("Subagents are turned off in ThinkRail's settings.");
				}
				return definition.execute(...args);
			},
		},
	};
}

/** Runs before `session_start`; `onClaim` fires whenever a foreign source adds a sub-agent tool name. */
export function guardSubagentTools(
	session: AgentSession,
	{ isEnabled, onClaim }: { isEnabled: () => boolean; onClaim: () => void },
): void {
	const { extensions, runtime } = session.resourceLoader.getExtensions();
	const activationSource = activationSources.get(session) ?? new Map<string, string>();
	activationSources.set(session, activationSource);
	const dropGroup = ({ tools }: LoadedExtension) => {
		for (const name of SUBAGENT_TOOLS) tools.delete(name);
	};
	extensions.filter(({ path }) => isSwitchedOff(path)).forEach(dropGroup);
	const first = foreignHolder(extensions);
	for (const extension of extensions) {
		const { tools } = extension;
		if (first && sourceOf(first).key !== sourceOf(extension).key) dropGroup(extension);
		const set = tools.set.bind(tools);
		tools.set = (name, registered) => {
			if (!isSubagentTool(name)) return set(name, registered);
			const { key } = sourceOf(extension);
			const holder = foreignHolder(extensions);
			if (holder ? sourceOf(holder).key !== key : isSwitchedOff(extension.path)) return tools;
			const tool = withholdable(session, registered, isEnabled);
			const claims = isForeign(extension) && !tools.has(name);
			if (claims) {
				extensions.filter((other) => !isForeign(other)).forEach(dropGroup);
				if (activationSource.get(name) !== key) {
					// pi carries an active name over to a new tool, on a reload only once it is registered.
					set(name, tool);
					runtime.refreshTools();
					tools.delete(name);
					runtime.refreshTools();
				}
			}
			activationSource.set(name, key);
			set(name, tool);
			if (claims) onClaim();
			return tools;
		};
	}
	for (const { tools } of extensions) {
		for (const [name, tool] of [...tools].filter(([name]) => isSubagentTool(name))) {
			tools.delete(name);
			tools.set(name, tool);
		}
	}
	if (first) runtime.refreshTools();
}

/** The portable extension deactivates its names when it starts disabled, whoever owns them; here the host hides them. */
export function withHostActivation(extension: ExtensionFactory): ExtensionFactory {
	return (pi) => extension({ ...pi, setActiveTools: () => {} });
}

function workingHolder(session: AgentSession): LoadedExtension | undefined {
	const holder = foreignHolder(session.resourceLoader.getExtensions().extensions);
	return holder && !isSwitchedOff(holder.path) ? holder : undefined;
}

export function foreignSubagentOwner(session: AgentSession): string | undefined {
	const holder = workingHolder(session);
	return holder && sourceOf(holder).name;
}

const announced = new WeakMap<AgentSession, Set<string>>();

export function announceSubagentOwner(session: AgentSession): void {
	if (switchedOffSessions.has(session)) return;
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
