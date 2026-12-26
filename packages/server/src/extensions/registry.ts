import askUserQuestion from "@thinkrail/ext-ask-user-question/server";
import claudeMem from "@thinkrail/ext-claude-mem/server";
import nextSteps from "@thinkrail/ext-next-steps/server";
import outputs from "@thinkrail/ext-outputs/server";
import sessionInsights from "@thinkrail/ext-session-insights/server";
import visualize from "@thinkrail/ext-visualize/server";
import webAccess from "@thinkrail/ext-web-access/server";
import type { ServerExtension } from "@thinkrail/extension-api/server";
import { type InstalledServerExtension, installedExtensions } from "./installed";

export interface ServerExtensionEntry {
	readonly specifier: string;
	readonly extension: ServerExtension;
	readonly installed?: Pick<InstalledServerExtension, "skillRoots" | "protectedTools">;
}

export const builtinServerExtensions: readonly ServerExtensionEntry[] = [
	{ specifier: "@thinkrail/ext-visualize/server", extension: visualize },
	{ specifier: "@thinkrail/ext-ask-user-question/server", extension: askUserQuestion },
	{ specifier: "@thinkrail/ext-web-access/server", extension: webAccess },
	{ specifier: "@thinkrail/ext-next-steps/server", extension: nextSteps },
	{ specifier: "@thinkrail/ext-outputs/server", extension: outputs },
	{ specifier: "@thinkrail/ext-session-insights/server", extension: sessionInsights },
	{ specifier: "@thinkrail/ext-claude-mem/server", extension: claudeMem },
];

export const WEB_ONLY_BUILTIN_EXTENSION_NAMES: readonly string[] = ["hint-mode"];

export function builtinExtensionNames(): string[] {
	return [
		...builtinServerExtensions.map((entry) => entry.extension.name),
		...WEB_ONLY_BUILTIN_EXTENSION_NAMES,
	];
}

const installedEntries = new WeakMap<InstalledServerExtension, ServerExtensionEntry>();
let current: {
	servers: readonly InstalledServerExtension[];
	entries: readonly ServerExtensionEntry[];
} = { servers: [], entries: builtinServerExtensions };

function entryOf(server: InstalledServerExtension): ServerExtensionEntry {
	let entry = installedEntries.get(server);
	if (!entry) {
		entry = {
			specifier: server.entry,
			extension: server.extension,
			installed: server,
		};
		installedEntries.set(server, entry);
	}
	return entry;
}

/** Built-ins first, then the loaded installed extensions; the same array until that set changes. */
export function serverExtensions(): readonly ServerExtensionEntry[] {
	const servers = installedExtensions()?.servers() ?? [];
	if (servers !== current.servers) {
		current = {
			servers,
			entries:
				servers.length === 0
					? builtinServerExtensions
					: [...builtinServerExtensions, ...servers.map(entryOf)],
		};
	}
	return current.entries;
}
