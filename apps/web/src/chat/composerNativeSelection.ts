import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { DirectEditorProps, EditorView } from "@tiptap/pm/view";

type NativeView = Pick<EditorView, "dom" | "hasFocus" | "posAtDOM">;
type NativeRange = readonly [Node, number, Node, number];

const nativeKey = new PluginKey("composerNativeSelection");
const synced = new WeakMap<object, NativeRange>();

export function nativeRange(view: NativeView): NativeRange | undefined {
	const native = view.hasFocus() ? view.dom.ownerDocument.getSelection() : null;
	const anchor = native?.anchorNode;
	const focus = native?.focusNode;
	return native && anchor && focus && view.dom.contains(anchor) && view.dom.contains(focus)
		? [anchor, native.anchorOffset, focus, native.focusOffset]
		: undefined;
}

export function withNativeSelection(
	view: NativeView,
	tr: Transaction,
	rendered: NativeRange | undefined,
): Transaction {
	const native = rendered && nativeRange(view);
	if (!rendered || !native || native.every((part, index) => part === rendered[index])) return tr;
	if (!(tr.selection instanceof TextSelection)) return tr;
	const [anchorNode, anchorOffset, focusNode, focusOffset] = native;
	const anchor = view.posAtDOM(anchorNode, anchorOffset, 1);
	const head = view.posAtDOM(focusNode, focusOffset, 1);
	if (anchor === tr.selection.anchor && head === tr.selection.head) return tr;
	const inline = (pos: number) => pos >= 0 && tr.doc.resolve(pos).parent.inlineContent;
	return inline(anchor) && inline(head)
		? tr.setSelection(TextSelection.create(tr.doc, anchor, head))
		: tr;
}

export function dispatchWithNativeSelection(
	view: NativeView & Pick<EditorView, "dispatch">,
	tr: Transaction,
): void {
	view.dispatch(withNativeSelection(view, tr, synced.get(view)));
}

export function setPropsWithNativeSelection(
	view: NativeView & Pick<EditorView, "state" | "composing" | "dispatch" | "setProps">,
	props: Partial<DirectEditorProps>,
): void {
	const tr = view.composing ? null : withNativeSelection(view, view.state.tr, synced.get(view));
	if (tr?.selectionSet) view.dispatch(tr);
	view.setProps(props);
}

export function composerNativeSelectionPlugin(): Plugin {
	return new Plugin({
		key: nativeKey,
		props: {
			handleDOMEvents: {
				blur(view) {
					synced.delete(view);
					return false;
				},
			},
		},
		view(view) {
			const record = () => {
				const range = nativeRange(view);
				if (range) synced.set(view, range);
				else synced.delete(view);
			};
			record();
			return {
				update: record,
				destroy: () => synced.delete(view),
			};
		},
	});
}
