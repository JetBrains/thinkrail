import type { ResolvedPos } from "@tiptap/pm/model";
import {
	type EditorState,
	Plugin,
	PluginKey,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import { canFenceCode, fenceCodeDraft } from "./composerCode";
import { type ComposerDraft, editDraft } from "./composerDraft";
import { CHIP_PLACEHOLDER, composerFences } from "./composerFence";
import { COMPOSER_STRUCTURE, isMetaOnly } from "./composerHistory";
import { markdownAround } from "./composerMarkdown";
import type { PasteMarkdown, PasteRequest } from "./composerPasteMarkdown";
import {
	codeBlockOf,
	isTableTextblock,
	readComposerDoc,
	replaceComposerDraft,
	toDocPos,
	toTextOffset,
} from "./composerSource";
import { draftEnd, isLiveMarkdown } from "./composerStructure";

export type PasteConversion = "code" | "markdown";

export type PasteConvert = (
	request: PasteRequest,
	signal: AbortSignal,
) => Promise<PasteMarkdown | null>;

export interface PasteWorker {
	postMessage(request: PasteRequest): void;
	terminate(): void;
	addEventListener(
		type: "message" | "error" | "messageerror",
		listener: (event: MessageEvent<PasteMarkdown | null>) => void,
	): void;
}

export interface PasteOffer {
	from: number;
	to: number;
	folded: boolean;
	code: "wrap" | "reveal" | null;
	markdown: PasteMarkdown | null;
	text: string | null;
	html: string | null;
	pending: boolean;
}

interface ProbeView {
	state: EditorState;
	dispatch: (tr: Transaction) => void;
}

export const PASTE_PROBE_LIMIT = 512_000;

const pasteKey = new PluginKey<PasteOffer | null>("composerPaste");

export function pasteWorker(spawn: () => PasteWorker | null): PasteConvert {
	return (request, signal) =>
		new Promise((resolve) => {
			if (signal.aborted) {
				resolve(null);
				return;
			}
			const worker = spawn();
			if (!worker) {
				resolve(null);
				return;
			}
			const finish = (result: PasteMarkdown | null) => {
				signal.removeEventListener("abort", cancel);
				worker.terminate();
				resolve(result);
			};
			const cancel = () => finish(null);
			signal.addEventListener("abort", cancel);
			worker.addEventListener("message", (event) => finish(event.data ?? null));
			worker.addEventListener("error", cancel);
			worker.addEventListener("messageerror", cancel);
			worker.postMessage(request);
		});
}

const convertInWorker = pasteWorker(() =>
	typeof Worker === "undefined"
		? null
		: new Worker(new URL("./composerPaste.worker.ts", import.meta.url), { type: "module" }),
);

export function pasteOfferOf(state: EditorState): PasteOffer | null {
	return pasteKey.getState(state) ?? null;
}

function withoutChips(draft: ComposerDraft, from: number, to: number): ComposerDraft {
	return { text: draft.text, chips: draft.chips.filter((c) => c.to <= from || c.from >= to) };
}

function codePlace($from: ResolvedPos, $to: ResolvedPos): "body" | "fence" | null {
	const block = codeBlockOf($from.parent) ?? codeBlockOf($to.parent);
	if (!block) return null;
	const { openTo, closeFrom } = block.parts;
	const inBody =
		$from.parent === $to.parent &&
		$from.parentOffset > openTo &&
		$to.parentOffset <= (closeFrom ?? $to.parent.content.size);
	return inBody ? "body" : "fence";
}

function lineBefore($pos: ResolvedPos): string {
	const at = $pos.parentOffset;
	const head = $pos.parent.textBetween(Math.max(0, at - 4), at, undefined, CHIP_PLACEHOLDER);
	return head.slice(head.lastIndexOf("\n") + 1);
}

function lineAfter($pos: ResolvedPos): string {
	const { parent } = $pos;
	let rest = "";
	for (let i = $pos.index(), skip = $pos.textOffset; i < parent.childCount; i++, skip = 0) {
		const child = parent.child(i);
		const text = child.isText ? (child.text ?? "").slice(skip) : CHIP_PLACEHOLDER;
		const end = text.indexOf("\n");
		if (end >= 0) return rest + text.slice(0, end);
		rest += text;
	}
	return rest;
}

function fencesInPlace(before: EditorState, text: string): boolean {
	const { $from, $to } = before.selection;
	const lead = lineBefore($from);
	const from = lead.length;
	return canFenceCode({ text: lead + text + lineAfter($to), chips: [] }, from, from + text.length);
}

export function offerPaste(
	before: EditorState,
	tr: Transaction,
	text: string,
	folded: boolean,
	html: string | null,
): Transaction {
	const { $from, $to, from: start, to: end } = before.selection;
	if (isTableTextblock($from.parent) || isTableTextblock($to.parent)) return tr;
	const to = toTextOffset(tr.doc, tr.selection.head);
	const from = to - text.length;
	if (from < toTextOffset(before.doc, start)) return tr;
	const place = codePlace($from, $to);
	const inCode =
		place === "body" ||
		markdownAround(before, start, end).some(
			(construct) => construct.kind === "code" && construct.from < start && end < construct.to,
		);
	const multiline = folded || text.includes("\n");
	const code = inCode
		? folded
			? "reveal"
			: null
		: multiline && place === null && /\S/.test(text) && fencesInPlace(before, text)
			? "wrap"
			: null;
	const captured = !inCode && html && html.length <= PASTE_PROBE_LIMIT ? html : null;
	const pending = !inCode && (captured !== null || folded || text.includes("\t"));
	if (!code && !pending) return tr;
	const offer: PasteOffer = {
		from,
		to,
		folded,
		code,
		markdown: null,
		text: pending ? text : null,
		html: captured,
		pending,
	};
	return tr.setMeta(pasteKey, offer);
}

function settled(offer: PasteOffer, markdown: PasteMarkdown | null): PasteOffer | null {
	const next = { ...offer, text: null, html: null, pending: false, markdown };
	return next.code || next.markdown !== null ? next : null;
}

function requestOf({ text, html, folded }: PasteOffer): PasteRequest {
	const source = text ?? "";
	const whole = source.length <= PASTE_PROBE_LIMIT;
	return { text: whole ? source : source.slice(0, PASTE_PROBE_LIMIT), whole, html, folded };
}

export function pasteProbe(view: ProbeView, convert: PasteConvert) {
	let running: { offer: PasteOffer; abort: AbortController } | null = null;
	const stop = () => {
		running?.abort.abort();
		running = null;
	};
	const update = () => {
		const offer = pasteOfferOf(view.state);
		if (running?.offer === offer) return;
		stop();
		if (!offer?.pending) return;
		const abort = new AbortController();
		running = { offer, abort };
		void convert(requestOf(offer), abort.signal)
			.catch(() => null)
			.then((markdown) => {
				if (abort.signal.aborted || pasteOfferOf(view.state) !== offer) return;
				running = null;
				const tr = view.state.tr.setMeta(pasteKey, settled(offer, markdown));
				view.dispatch(tr.setMeta("addToHistory", false));
			});
	};
	update();
	return { update, destroy: stop };
}

function blankLine(line: string): boolean {
	return /^[ \t]*$/.test(line);
}

function indentWidth(prefix: string): number {
	let width = 0;
	for (const char of prefix) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
	return width;
}

export function gapBefore(text: string, at: number): string {
	if (at === 0) return "";
	const lineStart = text.lastIndexOf("\n", at - 1) + 1;
	const prefix = text.slice(lineStart, at);
	if (!blankLine(prefix)) return "\n\n";
	if (indentWidth(prefix) >= 4) return "\n";
	if (lineStart === 0) return "";
	const previous = text.lastIndexOf("\n", lineStart - 2) + 1;
	return blankLine(text.slice(previous, lineStart - 1)) ? "" : "\n";
}

export function gapAfter(text: string, at: number, table: boolean): string {
	const lineEnd = text.indexOf("\n", at);
	if (!blankLine(text.slice(at, lineEnd < 0 ? text.length : lineEnd))) return "\n\n";
	if (lineEnd < 0) return "";
	if (table) return "\n\n";
	const next = text.indexOf("\n", lineEnd + 1);
	return blankLine(text.slice(lineEnd + 1, next < 0 ? text.length : next)) ? "" : "\n";
}

function trailingCodeBody(markdown: string): number | null {
	const fence = composerFences(markdown).at(-1);
	if (fence?.to !== markdown.length || fence.closeFrom === null) return null;
	return fence.closeFrom > fence.openTo + 1 ? fence.closeFrom - 1 : null;
}

function markdownDraft(
	draft: ComposerDraft,
	from: number,
	to: number,
	markdown: PasteMarkdown,
): { draft: ComposerDraft; caret: number } {
	if (markdown === "literal") return { draft, caret: to };
	const lead = markdown.open ? gapBefore(draft.text, from) : "";
	const trail = markdown.close ? gapAfter(draft.text, to, markdown.table) : "";
	const start = from + lead.length;
	const end = start + markdown.markdown.length;
	const next = editDraft(draft, from, to, lead + markdown.markdown + trail);
	const body = markdown.close && !markdown.table ? trailingCodeBody(markdown.markdown) : null;
	if (body !== null) return { draft: next, caret: start + body };
	return {
		draft: next,
		caret: !markdown.table ? end : trail ? end + trail.length : next.text.length,
	};
}

export function convertPaste(state: EditorState, kind: PasteConversion): Transaction | null {
	const offer = pasteOfferOf(state);
	if (!offer) return null;
	const { from, to, markdown, code } = offer;
	const revealed = withoutChips(readComposerDoc(state.doc), from, to);
	const fenced = kind === "code" && code === "wrap" ? fenceCodeDraft(revealed, from, to) : null;
	const next =
		kind === "markdown"
			? markdown === null
				? null
				: markdownDraft(revealed, from, to, markdown)
			: code === "reveal"
				? { draft: revealed, caret: to }
				: fenced && { draft: fenced.draft, caret: fenced.to };
	if (!next) return null;
	const tr = replaceComposerDraft(state.tr, next.draft);
	tr.setSelection(
		next.caret === next.draft.text.length
			? draftEnd(tr.doc, isLiveMarkdown(state))
			: TextSelection.create(tr.doc, toDocPos(tr.doc, next.caret)),
	);
	return tr.setMeta(pasteKey, null).scrollIntoView();
}

export function dismissPaste(state: EditorState): Transaction | null {
	if (!pasteOfferOf(state)) return null;
	return state.tr.setMeta(pasteKey, null).setMeta("addToHistory", false);
}

export function composerPastePlugin(convert: PasteConvert = convertInWorker): Plugin {
	return new Plugin<PasteOffer | null>({
		key: pasteKey,
		state: {
			init: () => null,
			apply(tr, offer) {
				const meta: PasteOffer | null | undefined = tr.getMeta(pasteKey);
				if (meta !== undefined) return meta;
				if (!offer || !tr.docChanged || tr.getMeta(COMPOSER_STRUCTURE) || isMetaOnly(tr))
					return offer;
				return null;
			},
		},
		view: (view) => pasteProbe(view, convert),
	});
}
