import type {
	ExtensionCatalogEntry,
	ExtensionSettingDescriptor,
	PiPackageResource,
	PiPackageSummary,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import type { Translator } from "@thinkrail/locales/react";
import { supportsShellContributions, type useWebExtensions } from "@/extensions";
import { SETTING } from "./settingsCatalog";
import { installedExtensionSettingId } from "./settingsSearch";

export type ExtensionBadge = "builtin" | "community" | "package";

export type ExtensionAdd =
	| { readonly kind: "tools"; readonly ids: readonly string[] }
	| { readonly kind: "commands"; readonly names: readonly string[] }
	| { readonly kind: "skills"; readonly names: readonly string[] }
	| { readonly kind: "prompts"; readonly names: readonly string[] }
	| { readonly kind: "cards" }
	| { readonly kind: "forYou" };

/** The one button that fixes an attention state, shown on its row in Needs attention. */
export type ExtensionFix = "update" | "reveal" | "remove";

export type ExtensionAttention =
	| { readonly kind: "failed"; readonly error: string; readonly fix: ExtensionFix }
	| { readonly kind: "incompatible"; readonly error: string | undefined; readonly fix: "update" }
	| { readonly kind: "notInstalled"; readonly fix: "remove" }
	| { readonly kind: "webFailed"; readonly message: string; readonly fix: "update" }
	| { readonly kind: "update"; readonly fix: "update" };

export interface ExtensionActions {
	readonly update: boolean;
	/** The folder Open folder reveals, when the kind has one. */
	readonly reveal: string | undefined;
	readonly remove: boolean;
}

interface ItemBase {
	readonly key: string;
	readonly name: string;
	readonly title: string;
	readonly description: string;
	readonly adds: readonly ExtensionAdd[];
	readonly attention: ExtensionAttention | null;
	readonly enabled: boolean;
	readonly switchable: boolean;
	readonly actions: ExtensionActions;
}

export type ExtensionItem =
	| (ItemBase & {
			readonly badge: "builtin";
			readonly entry: ExtensionCatalogEntry;
			readonly webOnly: boolean;
	  })
	| (ItemBase & { readonly badge: "community"; readonly entry: ExtensionCatalogEntry })
	| (ItemBase & { readonly badge: "package"; readonly summary: PiPackageSummary });

export interface WebHalfInfo {
	readonly description?: MessageKey | undefined;
	readonly title?: MessageKey | undefined;
	/** It registers tool renderers: its results show as chat cards. */
	readonly cards: boolean;
	readonly webOnly?: boolean;
}

export interface WebOnlyInfo {
	readonly name: string;
	readonly title: MessageKey;
	readonly description?: MessageKey | undefined;
}

export interface ExtensionsModelInput {
	readonly builtins: readonly ExtensionCatalogEntry[];
	/** Web halves with no server entry the host catalog lacks (Hint mode). */
	readonly webOnly: readonly WebOnlyInfo[];
	/** The registered web halves by extension name. */
	readonly web: ReadonlyMap<string, WebHalfInfo>;
	readonly installed: readonly ExtensionCatalogEntry[];
	readonly packages: readonly PiPackageSummary[];
	readonly disabledExtensions: readonly string[];
	/** `installedExtensionKey`s the last extension update check flagged. */
	readonly extensionUpdates: ReadonlySet<string>;
	/** `piPackageKey`s the last package update check flagged. */
	readonly packageUpdates: ReadonlySet<string>;
	/** Installed extensions whose web half failed to load in this window, with the loader's message. */
	readonly webFailures: ReadonlyMap<string, string>;
}

const BUILTIN_DESCRIPTIONS: Readonly<Record<string, MessageKey>> = {
	"next-steps": "settings.extensions.next-steps.description",
	"session-insights": "settings.extensions.session-insights.description",
	visualize: "settings.extensions.visualize.description",
	"web-access": "settings.extensions.web-access.description",
};

export interface BuiltinSettingCopy {
	readonly title: MessageKey;
	readonly description: MessageKey;
	readonly settingId?: string;
}

const BUILTIN_SETTING_COPY: Readonly<Record<string, Readonly<Record<string, BuiltinSettingCopy>>>> =
	{
		"ask-user-question": {
			richPreviews: {
				title: "settings.extensions.ask-user-question.richPreviews.title",
				description: "settings.extensions.ask-user-question.richPreviews.description",
				settingId: SETTING.richPreviews.id,
			},
		},
	};

/** The locale copy of a built-in's declared setting; a setting without copy is not shown. */
export function builtinSettingCopy(name: string, key: string): BuiltinSettingCopy | undefined {
	if (!Object.hasOwn(BUILTIN_SETTING_COPY, name)) return undefined;
	const copy = BUILTIN_SETTING_COPY[name];
	return copy && Object.hasOwn(copy, key) ? copy[key] : undefined;
}

export function webHalfInfo(
	extensions: ReturnType<typeof useWebExtensions>,
): ReadonlyMap<string, WebHalfInfo> {
	return new Map(
		extensions.map(({ name, title, description, toolRenderers, panels }) => [
			name,
			{
				title,
				description,
				cards: Object.keys(toolRenderers ?? {}).length > 0,
				webOnly: title !== undefined && !toolRenderers && !panels,
			},
		]),
	);
}

export function localizedInstalledEntry(
	t: Translator,
	entry: ExtensionCatalogEntry,
	web: WebHalfInfo | undefined,
): ExtensionCatalogEntry {
	if (!supportsShellContributions(entry.web?.api)) return entry;
	const description =
		web?.description ??
		(entry.description && Object.hasOwn(BUILTIN_DESCRIPTIONS, entry.name)
			? BUILTIN_DESCRIPTIONS[entry.name]
			: undefined);
	return {
		...entry,
		...(web?.title ? { title: t(web.title) } : {}),
		...(description ? { description: t(description) } : {}),
	};
}

export function settingCopy(item: ExtensionItem, key: string): BuiltinSettingCopy | undefined {
	if (
		item.badge === "package" ||
		(item.badge === "community" && !supportsShellContributions(item.entry.web?.api))
	)
		return undefined;
	return builtinSettingCopy(item.name, key);
}

export function installedExtensionKey(
	entry: Pick<ExtensionCatalogEntry, "source" | "name">,
): string {
	return `extension\0${entry.source ?? entry.name}`;
}

function packageItemKey(target: Pick<PiPackageSummary, "scope" | "source">): string {
	return `package:${target.scope}:${target.source}`;
}

export type ExtensionSourceKind = "npm" | "git" | "local";

export function extensionSourceKind(source: string): ExtensionSourceKind {
	if (source.startsWith("npm:")) return "npm";
	if (/^(git:|github:|https?:|ssh:|git@)/.test(source)) return "git";
	return "local";
}

/** The key a package row's busy, error and update state hangs on: pi keys a declaration by scope and source. */
export function piPackageKey(target: Pick<PiPackageSummary, "scope" | "source">): string {
	return `${target.scope}\0${target.source}`;
}

function resourceNames(resources: readonly PiPackageResource[], type: "skills" | "prompts") {
	return resources.filter((resource) => resource.type === type && resource.enabled);
}

function packageAdds(summary: PiPackageSummary): ExtensionAdd[] {
	const loaded = summary.supersededBy
		? []
		: summary.resources.filter((resource) => resource.type === "extensions" && resource.enabled);
	const tools = loaded.flatMap((resource) => resource.tools ?? []);
	const commands = loaded.flatMap((resource) => resource.commands ?? []);
	const skills = resourceNames(summary.resources, "skills").map((r) => r.displayName);
	const prompts = resourceNames(summary.resources, "prompts").map((r) => r.displayName);
	return [
		...(tools.length > 0 ? [{ kind: "tools", ids: tools } as const] : []),
		...(commands.length > 0 ? [{ kind: "commands", names: commands } as const] : []),
		...(skills.length > 0 ? [{ kind: "skills", names: skills } as const] : []),
		...(prompts.length > 0 ? [{ kind: "prompts", names: prompts } as const] : []),
	];
}

function entryAdds(tools: readonly string[], cards: boolean): ExtensionAdd[] {
	return [
		...(tools.length > 0 ? [{ kind: "tools", ids: tools } as const] : []),
		...(cards ? [{ kind: "cards" } as const] : []),
	];
}

const NO_ACTIONS: ExtensionActions = { update: false, reveal: undefined, remove: false };

function builtinItem(
	t: Translator,
	entry: ExtensionCatalogEntry,
	input: ExtensionsModelInput,
): ExtensionItem {
	const web = input.web.get(entry.name);
	const descriptionKey = BUILTIN_DESCRIPTIONS[entry.name];
	return {
		badge: "builtin",
		entry,
		webOnly: false,
		key: `builtin:${entry.name}`,
		name: entry.name,
		title: web?.title ? t(web.title) : entry.title,
		description:
			descriptionKey && entry.description ? t(descriptionKey) : (entry.description ?? ""),
		adds: entryAdds(entry.tools, web?.cards === true),
		attention: null,
		enabled: !input.disabledExtensions.includes(entry.name),
		switchable: true,
		actions: NO_ACTIONS,
	};
}

function webOnlyItem(t: Translator, info: WebOnlyInfo, input: ExtensionsModelInput): ExtensionItem {
	const title = t(info.title);
	const description = info.description ? t(info.description) : "";
	return {
		badge: "builtin",
		entry: {
			name: info.name,
			title,
			...(description ? { description } : {}),
			enabled: true,
			tools: [],
			hasChildExtensions: false,
		},
		webOnly: true,
		key: `builtin:${info.name}`,
		name: info.name,
		title,
		description,
		adds: [{ kind: "forYou" }],
		attention: null,
		enabled: !input.disabledExtensions.includes(info.name),
		switchable: true,
		actions: NO_ACTIONS,
	};
}

function communityAttention(
	entry: ExtensionCatalogEntry,
	input: ExtensionsModelInput,
): ExtensionAttention | null {
	const state = entry.state ?? "loaded";
	if (state === "failed") return { kind: "failed", error: entry.error ?? "", fix: "update" };
	if (state === "incompatible") return { kind: "incompatible", error: entry.error, fix: "update" };
	const webFailure = entry.web ? input.webFailures.get(entry.name) : undefined;
	if (webFailure !== undefined) return { kind: "webFailed", message: webFailure, fix: "update" };
	if (input.extensionUpdates.has(installedExtensionKey(entry))) {
		return { kind: "update", fix: "update" };
	}
	return null;
}

function communityItem(
	t: Translator,
	source: ExtensionCatalogEntry,
	input: ExtensionsModelInput,
): ExtensionItem {
	const web = input.web.get(source.name);
	const entry = localizedInstalledEntry(t, source, web);
	const cards = supportsShellContributions(entry.web?.api)
		? web?.cards === true
		: entry.web !== undefined;
	const adds = entryAdds(entry.tools, cards);
	const runs = (entry.state ?? "loaded") === "loaded";
	return {
		badge: "community",
		entry,
		key: `extension:${entry.source ?? entry.name}`,
		name: entry.name,
		title: entry.title,
		description: entry.description ?? "",
		adds: runs
			? adds.length === 0 && web?.webOnly && !entry.hasParentExtensions
				? [{ kind: "forYou" }]
				: adds
			: [],
		attention: communityAttention(entry, input),
		enabled: !input.disabledExtensions.includes(entry.name),
		switchable: runs,
		actions: { update: true, reveal: undefined, remove: true },
	};
}

function packageAttention(
	summary: PiPackageSummary,
	input: ExtensionsModelInput,
): ExtensionAttention | null {
	if (summary.installedPath === undefined) return { kind: "notInstalled", fix: "remove" };
	const loadError = summary.enabled
		? summary.resources.find((resource) => resource.enabled && resource.error)?.error
		: undefined;
	if (loadError !== undefined) return { kind: "failed", error: loadError, fix: "reveal" };
	if (input.packageUpdates.has(piPackageKey(summary))) return { kind: "update", fix: "update" };
	return null;
}

function packageItem(summary: PiPackageSummary, input: ExtensionsModelInput): ExtensionItem {
	return {
		badge: "package",
		summary,
		key: packageItemKey(summary),
		name: summary.name,
		title: summary.name,
		description: summary.description ?? "",
		adds: summary.enabled ? packageAdds(summary) : [],
		attention: packageAttention(summary, input),
		enabled: summary.enabled,
		switchable: summary.installedPath !== undefined,
		actions: {
			update: input.packageUpdates.has(piPackageKey(summary)),
			reveal: summary.installedPath,
			remove: true,
		},
	};
}

/** Every installed extension as one list: built-ins (host order, then web-only), community extensions (host order), pi packages (user scope first, then by name). */
export function extensionItems(t: Translator, input: ExtensionsModelInput): ExtensionItem[] {
	const builtinNames = new Set(input.builtins.map((entry) => entry.name));
	const packages = [...input.packages].sort((a, b) =>
		a.scope === b.scope ? a.name.localeCompare(b.name) : a.scope === "user" ? -1 : 1,
	);
	return [
		...input.builtins.map((entry) => builtinItem(t, entry, input)),
		...input.webOnly
			.filter((info) => !builtinNames.has(info.name))
			.map((info) => webOnlyItem(t, info, input)),
		...input.installed.map((entry) => communityItem(t, entry, input)),
		...packages.map((summary) => packageItem(summary, input)),
	];
}

/** Every tool id the catalog records for an item, whether or not it is on or loaded now. */
function recordedToolIds(item: ExtensionItem): readonly string[] {
	if (item.badge !== "package") return item.entry.tools;
	return item.summary.resources.flatMap((resource) =>
		resource.type === "extensions" ? (resource.tools ?? []) : [],
	);
}

export function matchesExtensionQuery(item: ExtensionItem, query: string): boolean {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	const tools = recordedToolIds(item);
	return [item.title, item.name, item.description, ...tools].some((field) =>
		field.toLowerCase().includes(needle),
	);
}

export interface ExtensionSplit {
	readonly attention: readonly ExtensionItem[];
	readonly all: readonly ExtensionItem[];
}

/** Items with a problem or an update are pinned to Needs attention; the rest form the list. */
export function splitExtensions(items: readonly ExtensionItem[], query = ""): ExtensionSplit {
	const shown = items.filter((item) => matchesExtensionQuery(item, query));
	return {
		attention: shown.filter((item) => item.attention !== null),
		all: shown.filter((item) => item.attention === null),
	};
}

/** The declared settings an item's details view shows: a built-in's need locale copy, and an extension that does not run shows none. */
export function itemSettings(item: ExtensionItem): readonly ExtensionSettingDescriptor[] {
	if (item.badge === "package") return [];
	const settings = item.entry.settings ?? [];
	if (item.badge === "builtin") {
		return settings.filter((setting) => builtinSettingCopy(item.name, setting.key) !== undefined);
	}
	return (item.entry.state ?? "loaded") === "loaded" ? settings : [];
}

/** The search-jump ids that land inside an item's details view. */
export function detailSettingIds(item: ExtensionItem): string[] {
	const settings = itemSettings(item).flatMap((setting) => {
		const settingId = settingCopy(item, setting.key)?.settingId;
		if (item.badge !== "builtin" && !settingId)
			return [installedExtensionSettingId(item.name, setting.key)];
		return settingId ? [settingId] : [];
	});
	return item.badge === "community"
		? [installedExtensionSettingId(item.name), ...settings]
		: settings;
}

export type ExtensionsTab = "installed" | "discover";

export type ExtensionsView =
	| { readonly tab: ExtensionsTab }
	| { readonly detail: string }
	| { readonly advanced: true };

const LIST_IDS: ReadonlySet<string> = new Set([
	SETTING.bundledExtensions.id,
	SETTING.installedPackages.id,
]);

/** A jump to the Installed list itself clears its filter, so the rows it lands on are there. */
export function jumpClearsFilter(id: string): boolean {
	return LIST_IDS.has(id);
}

const INSTALLED_TAB_IDS: ReadonlySet<string> = new Set([
	SETTING.bundledExtensions.id,
	SETTING.installedPackages.id,
]);

/** Where a search jump to `id` lands on the Extensions page, or `null` when the page does not own it (yet). */
export function jumpView(id: string, items: readonly ExtensionItem[]): ExtensionsView | null {
	if (id === SETTING.extensionBrowse.id || id === SETTING.installPackage.id) {
		return { tab: "discover" };
	}
	if (id === SETTING.extensionFiles.id) return { advanced: true };
	const owner = items.find((item) => detailSettingIds(item).includes(id));
	if (owner) return { detail: owner.key };
	return INSTALLED_TAB_IDS.has(id) ? { tab: "installed" } : null;
}

/** One kind of contribution in plain words: "2 agent tools", "chat cards". */
export function addLabel(t: Translator, add: ExtensionAdd): string {
	switch (add.kind) {
		case "tools":
			return t("settings.extensions.adds.tools", { count: add.ids.length });
		case "commands":
			return t("settings.extensions.adds.commands", { count: add.names.length });
		case "skills":
			return t("settings.extensions.adds.skills", { count: add.names.length });
		case "prompts":
			return t("settings.extensions.adds.prompts", { count: add.names.length });
		case "cards":
			return t("settings.extensions.adds.cards");
		case "forYou":
			return t("settings.extensions.adds.forYou");
	}
}

/** "Adds 2 agent tools · chat cards" in plain words; a web-only extension reads "For you, not the agent". */
export function addsLine(t: Translator, adds: readonly ExtensionAdd[]): string | null {
	if (adds.length === 0) return null;
	const listed = adds.filter((add) => add.kind !== "forYou");
	if (listed.length === 0) return t("settings.extensions.adds.forYou");
	return t("settings.extensions.adds", {
		list: listed.map((add) => addLabel(t, add)).join(" · "),
	});
}
