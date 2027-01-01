import type { KeybindingOverrides } from "@thinkrail/contracts";
import type { Translator } from "@thinkrail/locales/react";
import { REVIEW_SURFACE_COMMANDS, REVIEW_SURFACE_SCOPE } from "@thinkrail/resource-renderers";
import { browserPlatform } from "@thinkrail/ui/keyboard";
import type { LocalKeymap } from "@thinkrail/ui/local-keys";
import {
	currentWebExtensions,
	type RegisteredPanel,
	useWebExtensions,
	webExtensionCommands,
	webExtensionTitle,
} from "../extensions";
import {
	APP_LOCAL_SET,
	isAppLocalScope,
	type KeybindingEntry,
	type KeybindingList,
	keybindingKeys,
	keybindingLabel,
	keybindingList,
	LOCAL_SCOPES,
	type LocalCommandSet,
	type ResolvedKeybindings,
	resolveKeybindings,
	SHORTCUT_CATALOG,
} from "../keybindings";
import { isTextEntryTarget } from "../lib";
import { selectSupportsHistorySort, useAppStore } from "../store";
import { supportsKeybindings } from "../transport";

type KeybindingSource = Pick<
	ReturnType<typeof useAppStore.getState>,
	"keybindingOverrides" | "disabledExtensions" | "protocolVersion"
>;

const NO_OVERRIDES: KeybindingOverrides = {};

export const LOCAL_SETS: readonly LocalCommandSet[] = [
	APP_LOCAL_SET,
	{
		source: APP_LOCAL_SET.source,
		enabled: true,
		commands: REVIEW_SURFACE_COMMANDS.map(({ id, chords }) => ({
			id,
			scope: REVIEW_SURFACE_SCOPE,
			title: null,
			chords,
		})),
	},
];

const HISTORY_SORT_COMMAND = "history.sort";

const LOCAL_SETS_WITHOUT_HISTORY_SORT = LOCAL_SETS.map((set) => ({
	...set,
	commands: set.commands.filter(({ id }) => id !== HISTORY_SORT_COMMAND),
}));

let resolvedFor: {
	extensions: ReturnType<typeof currentWebExtensions>;
	overrides: KeybindingOverrides;
	disabled: readonly string[];
	historySort: boolean;
	keybindings: ResolvedKeybindings;
} | null = null;

export function selectKeybindings(state: KeybindingSource): ResolvedKeybindings {
	const overrides = supportsKeybindings(state.protocolVersion)
		? state.keybindingOverrides
		: NO_OVERRIDES;
	const disabled = state.disabledExtensions;
	const historySort = selectSupportsHistorySort(state);
	const extensions = currentWebExtensions();
	if (
		resolvedFor?.extensions === extensions &&
		resolvedFor.overrides === overrides &&
		resolvedFor.disabled === disabled &&
		resolvedFor.historySort === historySort
	) {
		return resolvedFor.keybindings;
	}
	const keybindings = resolveKeybindings({
		platform: browserPlatform(),
		overrides,
		extensions: webExtensionCommands(disabled),
		local: historySort ? LOCAL_SETS : LOCAL_SETS_WITHOUT_HISTORY_SORT,
	});
	resolvedFor = { extensions, overrides, disabled, historySort, keybindings };
	return keybindings;
}

let keymapFor: { keybindings: ResolvedKeybindings; keymap: LocalKeymap } | null = null;

export function selectLocalKeymap(state: KeybindingSource): LocalKeymap {
	const keybindings = selectKeybindings(state);
	if (keymapFor?.keybindings === keybindings) return keymapFor.keymap;
	const keymap: LocalKeymap = {
		platform: keybindings.platform,
		scopes: keybindings.local,
		isTextEntry: isTextEntryTarget,
	};
	keymapFor = { keybindings, keymap };
	return keymap;
}

export function useLocalKeymap(): LocalKeymap {
	useWebExtensions();
	return useAppStore(selectLocalKeymap);
}

export function currentKeybindings(): ResolvedKeybindings {
	return selectKeybindings(useAppStore.getState());
}

export function useResolvedKeybindings(): ResolvedKeybindings {
	useWebExtensions();
	return useAppStore(selectKeybindings);
}

export function useKeybindingKeys(id: string, options: { browser?: boolean } = {}): string[] {
	return keybindingKeys(useResolvedKeybindings(), id, options);
}

/** The command whose shortcut opens `panel`, when the resolver runs it for the panel's own extension. */
export function panelCommandId(
	keybindings: ResolvedKeybindings,
	{ extension, declaration }: RegisteredPanel,
): string | null {
	const id = declaration.rail?.command;
	const command = id === undefined ? undefined : keybindings.byId.get(id);
	return command?.extension === extension && command.scope === null ? command.id : null;
}

export function usePanelShortcutKeys(panel: RegisteredPanel): string[] | undefined {
	const keybindings = useResolvedKeybindings();
	const id = panelCommandId(keybindings, panel);
	return id === null ? undefined : keybindingKeys(keybindings, id);
}

export function useKeybindingLabel(id: string, options: { browser?: boolean } = {}): string {
	return keybindingLabel(useResolvedKeybindings(), id, options);
}

export function useKeybindingList(desktop: boolean): KeybindingList {
	const keybindings = useResolvedKeybindings();
	const disabled = useAppStore((state) => state.disabledExtensions);
	return keybindingList({
		desktop,
		keybindings,
		extensions: useWebExtensions().map(({ name, shortcuts = [] }) => ({
			extension: name,
			enabled: !disabled.includes(name),
			shortcuts,
		})),
	});
}

export function entryTitle(
	t: Translator,
	entry: Pick<KeybindingEntry, "title" | "position">,
): string {
	return entry.position === null ? t(entry.title) : t(entry.title, { position: entry.position });
}

export function commandTitle(t: Translator, list: KeybindingList, command: string): string {
	const entry =
		list.entries.find((candidate) => candidate.id === command) ??
		list.entries.find((candidate) => candidate.command === command);
	if (entry) return entryTitle(t, entry);
	const row = SHORTCUT_CATALOG.find((candidate) => candidate.id === command);
	return row ? t(row.title) : command;
}

export function scopeText(t: Translator, scope: string, kind: "where" | "inside"): string {
	if (isAppLocalScope(scope)) return t(LOCAL_SCOPES[scope][kind]);
	const owner = webExtensionCommands([]).find(({ commands }) =>
		commands.some((command) => command.scope === scope),
	)?.extension;
	const title = owner === undefined ? undefined : webExtensionTitle(owner);
	const name = title ? t(title) : (owner ?? scope);
	return t(
		kind === "where"
			? "settings.keyboard.editor.extensionWhere"
			: "settings.keyboard.editor.extensionInside",
		{ name },
	);
}
