import type { Node as PMNode } from "@tiptap/pm/model";
import {
	type EditorState,
	Plugin,
	PluginKey,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
	CODE_TOKEN_MAX_CHARS,
	type CodeTokenRange,
	highlightTokens,
	releaseHighlight,
} from "@/lib/highlightCode";
import { liveCodeBlocks } from "./composerSource";

export interface CodeTokenDeps {
	highlight(code: string, lang: string, key: string): Promise<readonly CodeTokenRange[] | null>;
	release(key: string): void;
}

interface TokenView {
	readonly state: EditorState;
	readonly composing: boolean;
	dispatch(tr: Transaction): void;
}

interface TokenBody {
	node: PMNode;
	from: number;
	to: number;
	code: string;
	lang: string;
	want: string;
}

interface Publication {
	remove: readonly Decoration[];
	add: readonly Decoration[];
}

const tokensKey = new PluginKey<DecorationSet>("composerCodeTokens");
const settlers = new WeakMap<EditorView, () => void>();
const syncedRanges = new WeakMap<EditorView, NativeRange>();
const bodies = new WeakMap<PMNode, readonly TokenBody[]>();
let views = 0;

function tokenBodies(doc: PMNode): readonly TokenBody[] {
	const cached = bodies.get(doc);
	if (cached) return cached;
	let budget = CODE_TOKEN_MAX_CHARS;
	const found = liveCodeBlocks(doc).map(({ pos, node, text, parts }) => {
		const code = text.slice(parts.bodyFrom, parts.bodyTo);
		const fits = !!parts.tag && code.length <= budget;
		if (fits) budget -= code.length;
		const from = pos + 1 + parts.bodyFrom;
		const want = fits ? `${parts.tag}\0${code}` : "";
		return { node, from, to: from + code.length, code, lang: parts.tag, want };
	});
	bodies.set(doc, found);
	return found;
}

type NativeView = Pick<EditorView, "dom" | "hasFocus" | "posAtDOM">;
type NativeRange = readonly [Node | null, number, Node | null, number];

export function nativeRange(view: NativeView): NativeRange | undefined {
	const native = view.hasFocus() ? view.dom.ownerDocument.getSelection() : null;
	return native
		? [native.anchorNode, native.anchorOffset, native.focusNode, native.focusOffset]
		: undefined;
}

export function withNativeSelection(
	view: NativeView,
	tr: Transaction,
	synced: NativeRange | undefined,
): Transaction {
	const native = nativeRange(view);
	if (!synced || !native || native.every((part, index) => part === synced[index])) return tr;
	const [anchorNode, anchorOffset, focusNode, focusOffset] = native;
	if (!anchorNode || !focusNode || !(tr.selection instanceof TextSelection)) return tr;
	if (!view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return tr;
	const anchor = view.posAtDOM(anchorNode, anchorOffset, 1);
	const head = view.posAtDOM(focusNode, focusOffset, 1);
	if (anchor === tr.selection.anchor && head === tr.selection.head) return tr;
	const inline = (pos: number) => pos >= 0 && tr.doc.resolve(pos).parent.inlineContent;
	return inline(anchor) && inline(head)
		? tr.setSelection(TextSelection.create(tr.doc, anchor, head))
		: tr;
}

export function codeTokenDecorations(state: EditorState): DecorationSet {
	return tokensKey.getState(state) ?? DecorationSet.empty;
}

function sameRanges(
	set: DecorationSet,
	{ from, to }: TokenBody,
	ranges: readonly CodeTokenRange[],
) {
	const found = set.find(from, to).sort((a, b) => a.from - b.from);
	return (
		found.length === ranges.length &&
		found.every((decoration, index) => {
			const range = ranges[index];
			return (
				!!range &&
				decoration.from - from === range[0] &&
				decoration.to - from === range[1] &&
				decoration.spec.token === range[2]
			);
		})
	);
}

function strayTokens(set: DecorationSet, found: readonly TokenBody[], end: number): Decoration[] {
	const stray: Decoration[] = [];
	let from = 0;
	for (const body of [...found.filter(({ want }) => want), { from: end, to: end }]) {
		const to = body.from;
		if (to > from)
			stray.push(
				...set.find(from, to).filter((decoration) => decoration.to > from && decoration.from < to),
			);
		from = body.to;
	}
	return stray;
}

export function codeTokenSync(view: TokenView, deps: CodeTokenDeps) {
	const id = ++views;
	const asked: (string | undefined)[] = [];
	const replies = new Map<string, readonly CodeTokenRange[]>();
	const pending = new Set<number>();
	let seen: readonly TokenBody[] = [];
	let sweep = false;
	let scheduled = false;
	let destroyed = false;
	const keyOf = (index: number) => `composer-code:${id}:${index}`;
	const releaseFrom = (start: number) => {
		for (let index = start; index < asked.length; index++)
			if (asked[index] !== undefined) deps.release(keyOf(index));
		asked.length = Math.min(asked.length, start);
	};
	const flush = () => {
		scheduled = false;
		if (destroyed || view.composing || !(pending.size || sweep)) return;
		const { doc } = view.state;
		const found = tokenBodies(doc);
		const set = codeTokenDecorations(view.state);
		const remove = sweep ? strayTokens(set, found, doc.content.size) : [];
		const add: Decoration[] = [];
		for (const index of pending) {
			const body = found[index];
			const ranges = body?.want ? replies.get(body.want) : undefined;
			if (!body || !ranges || sameRanges(set, body, ranges)) continue;
			remove.push(...set.find(body.from, body.to));
			for (const [start, end, token] of ranges)
				add.push(
					Decoration.inline(
						body.from + start,
						body.from + end,
						{ "data-code-token": token },
						{ token },
					),
				);
		}
		pending.clear();
		sweep = false;
		if (remove.length || add.length)
			view.dispatch(view.state.tr.setMeta(tokensKey, { remove, add } satisfies Publication));
	};
	const schedule = () => {
		if (scheduled || !(pending.size || sweep)) return;
		scheduled = true;
		queueMicrotask(flush);
	};
	const request = (index: number, { code, lang, want }: TokenBody) => {
		asked[index] = want;
		void deps.highlight(code, lang, keyOf(index)).then((ranges) => {
			if (destroyed || (!ranges && asked[index] !== want)) return;
			if (asked[index] === want) asked[index] = "";
			const found = tokenBodies(view.state.doc);
			if (!found.some((body) => body.want === want)) return;
			replies.set(want, ranges ?? []);
			found.forEach((body, at) => {
				if (body.want === want) pending.add(at);
			});
			schedule();
		});
	};
	const sync = () => {
		const found = tokenBodies(view.state.doc);
		const wanted = new Set(found.map(({ want }) => want));
		for (const want of replies.keys()) if (!wanted.has(want)) replies.delete(want);
		const nodes = found.map(({ node }) => node);
		found.forEach((body, index) => {
			const last = seen[index];
			const shared = nodes.indexOf(body.node) !== nodes.lastIndexOf(body.node);
			if (last?.node !== body.node || last.want !== body.want || shared) {
				pending.add(index);
				sweep = true;
			}
			if (!body.want) {
				if (asked[index]) {
					deps.release(keyOf(index));
					asked[index] = "";
				}
			} else if (!replies.has(body.want) && asked[index] !== body.want) request(index, body);
		});
		if (found.length !== seen.length) sweep = true;
		releaseFrom(found.length);
		seen = found;
	};
	sync();
	schedule();
	return {
		update(current: TokenView, previous: EditorState) {
			if (current.state.doc !== previous.doc) sync();
			if (!current.composing) schedule();
		},
		destroy() {
			destroyed = true;
			releaseFrom(0);
		},
	};
}

export function composerCodeTokensPlugin(
	deps: CodeTokenDeps = { highlight: highlightTokens, release: releaseHighlight },
): Plugin<DecorationSet> {
	return new Plugin<DecorationSet>({
		key: tokensKey,
		state: {
			init: () => DecorationSet.empty,
			apply(tr, set) {
				const published: Publication | undefined = tr.getMeta(tokensKey);
				const mapped = tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
				return published
					? mapped.remove([...published.remove]).add(tr.doc, [...published.add])
					: mapped;
			},
		},
		props: {
			decorations: codeTokenDecorations,
			handleDOMEvents: {
				blur(view) {
					syncedRanges.delete(view);
					return false;
				},
				compositionend(view) {
					const settle = settlers.get(view);
					if (settle) setTimeout(settle, 0);
					return false;
				},
			},
		},
		view(view) {
			const record = () => {
				const range = nativeRange(view);
				if (range) syncedRanges.set(view, range);
				else syncedRanges.delete(view);
			};
			const sync = codeTokenSync(
				{
					get state() {
						return view.state;
					},
					get composing() {
						return view.composing;
					},
					dispatch: (tr) => view.dispatch(withNativeSelection(view, tr, syncedRanges.get(view))),
				},
				deps,
			);
			record();
			settlers.set(view, () => {
				if (!view.isDestroyed) sync.update(view, view.state);
			});
			return {
				update(current, previous) {
					record();
					sync.update(current, previous);
				},
				destroy() {
					settlers.delete(view);
					syncedRanges.delete(view);
					sync.destroy();
				},
			};
		},
	});
}
