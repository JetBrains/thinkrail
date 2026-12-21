import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { codeNewline, indentCode, inLiveCode } from "./composerCode";
import { indentList, inLiveList, listNewline } from "./composerList";
import { atLiveTableGap, inLiveTable, moveTableCell, tableRowDown } from "./composerTableEdit";

export type LiveKey = "Enter" | "Tab" | "Shift-Tab" | "Escape";

type LiveView = { state: EditorState; dispatch: (tr: Transaction) => void };
type LiveCommand = (state: EditorState) => Transaction | null;

interface LiveContext {
	active(state: EditorState): boolean;
	readonly keys: Partial<Record<Exclude<LiveKey, "Escape">, LiveCommand>>;
}

const LIVE_CONTEXTS: readonly LiveContext[] = [
	{
		active: inLiveTable,
		keys: {
			Tab: (state) => moveTableCell(state, 1),
			"Shift-Tab": (state) => moveTableCell(state, -1),
			Enter: tableRowDown,
		},
	},
	{
		active: atLiveTableGap,
		keys: { "Shift-Tab": (state) => moveTableCell(state, -1) },
	},
	{
		active: inLiveCode,
		keys: {
			Tab: (state) => indentCode(state, 1),
			"Shift-Tab": (state) => indentCode(state, -1),
			Enter: codeNewline,
		},
	},
	{
		active: inLiveList,
		keys: {
			Tab: (state) => indentList(state, 1),
			"Shift-Tab": (state) => indentList(state, -1),
			Enter: listNewline,
		},
	},
];

const releaseKey = new PluginKey<boolean>("composerTabRelease");

export function liveKeyOf(
	event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">,
): LiveKey | null {
	if (event.altKey || event.ctrlKey || event.metaKey) return null;
	if (event.key === "Tab") return event.shiftKey ? "Shift-Tab" : "Tab";
	if (event.shiftKey) return null;
	return event.key === "Enter" || event.key === "Escape" ? event.key : null;
}

export function claimsEnter(state: EditorState): boolean {
	return LIVE_CONTEXTS.find((context) => context.active(state))?.keys.Enter !== undefined;
}

export function runLiveKey(view: LiveView, key: LiveKey): boolean {
	const { state } = view;
	const context = LIVE_CONTEXTS.find((candidate) => candidate.active(state));
	if (!context) return false;
	const released = releaseKey.getState(state) ?? false;
	if (key === "Escape") {
		if (released || !context.keys.Tab) return false;
		view.dispatch(state.tr.setMeta(releaseKey, true));
		return true;
	}
	if (released && key !== "Enter") return false;
	const tr = context.keys[key]?.(state);
	if (!tr) return false;
	if (!tr.docChanged) view.dispatch(tr);
	else {
		view.dispatch(closeHistory(tr));
		view.dispatch(closeHistory(view.state.tr));
	}
	return true;
}

export function composerContextPlugin(): Plugin<boolean> {
	return new Plugin<boolean>({
		key: releaseKey,
		state: {
			init: () => false,
			apply(tr, released, before, after) {
				const meta: unknown = tr.getMeta(releaseKey);
				if (typeof meta === "boolean") return meta;
				const { $head } = after.selection;
				const stays =
					$head.parent === before.selection.$head.parent &&
					$head.start() === before.selection.$head.start();
				return released && !tr.docChanged && stays;
			},
		},
		props: {
			handleDOMEvents: {
				focus(view) {
					if (releaseKey.getState(view.state))
						view.dispatch(view.state.tr.setMeta(releaseKey, false));
					return false;
				},
			},
		},
	});
}
