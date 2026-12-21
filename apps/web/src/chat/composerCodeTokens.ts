import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
	CODE_TOKEN_MAX_CHARS,
	type CodeTokenRange,
	highlightTokens,
	releaseHighlight,
} from "@/lib/highlightCode";
import { dispatchWithNativeSelection } from "./composerNativeSelection";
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
				compositionend(view) {
					const settle = settlers.get(view);
					if (settle) setTimeout(settle, 0);
					return false;
				},
			},
		},
		view(view) {
			const sync = codeTokenSync(
				{
					get state() {
						return view.state;
					},
					get composing() {
						return view.composing;
					},
					dispatch: (tr) => dispatchWithNativeSelection(view, tr),
				},
				deps,
			);
			settlers.set(view, () => {
				if (!view.isDestroyed) sync.update(view, view.state);
			});
			return {
				update: (current, previous) => sync.update(current, previous),
				destroy() {
					settlers.delete(view);
					sync.destroy();
				},
			};
		},
	});
}
