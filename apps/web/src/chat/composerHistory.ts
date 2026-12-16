import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Step, StepResult } from "@tiptap/pm/transform";
import { composerSourceEdit, toTextOffset } from "./composerSource";

export const COMPOSER_SYNC = "composerSync";
export const COMPOSER_STRUCTURE = "composerStructure";

interface Revision {
	meta: unknown;
}

interface MetaState {
	revision: Revision;
	meta: unknown;
	navigated: boolean;
}

const key = new PluginKey("composerMeta");

function metaState(state: EditorState): MetaState | undefined {
	return key.getState(state);
}

export function composerMeta<M>(state: EditorState): M {
	return key.getState(state)?.meta;
}

class MetaStep extends Step {
	readonly before: Revision;
	readonly after: Revision;

	constructor(before: Revision, after: Revision) {
		super();
		this.before = before;
		this.after = after;
	}
	apply(doc: PMNode) {
		return StepResult.ok(doc);
	}
	invert() {
		return new MetaStep(this.after, this.before);
	}
	map() {
		return this;
	}
	toJSON() {
		throw new Error("Composer history is local to the mounted editor");
	}
}

function nextRevision(state: EditorState, meta: unknown): MetaStep | null {
	const current = metaState(state);
	return current ? new MetaStep(current.revision, { meta }) : null;
}

export function withComposerMeta<M>(state: EditorState, tr: Transaction, meta: M): Transaction {
	const current = metaState(state);
	if (current?.meta === meta && !(tr.docChanged && current.navigated)) return tr;
	if (!tr.docChanged) return tr.setMeta(key, { meta });
	const step = nextRevision(state, meta);
	return step ? tr.step(step) : tr;
}

interface ComposerChange {
	start: number;
	end: number;
}

type MetaEdit<M> = (
	meta: NonNullable<M>,
	before: PMNode,
	after: PMNode,
	changed: ComposerChange,
) => M;

export function isMetaOnly(tr: Transaction): boolean {
	return tr.steps.length > 0 && tr.steps.every((step) => step instanceof MetaStep);
}

function changedSource(edits: readonly Transaction[], after: EditorState): ComposerChange {
	let range: ComposerChange | null = null;
	for (const tr of edits) {
		const edit = tr.docChanged ? composerSourceEdit(tr) : null;
		if (!edit) continue;
		const { from, to, length } = edit;
		range = range
			? {
					start: Math.min(range.start, from),
					end: range.end >= to ? range.end + length - (to - from) : from + length,
				}
			: { start: from, end: from + length };
	}
	if (range) return range;
	const caret = toTextOffset(after.doc, after.selection.from);
	return { start: caret, end: caret };
}

export function composerMetaPlugin<M>(edit: MetaEdit<M>): Plugin {
	return new Plugin<MetaState>({
		key,
		state: {
			init: () => ({ revision: { meta: null }, meta: null, navigated: false }),
			apply(tr, previous) {
				const navigation: { meta: unknown } | undefined = tr.getMeta(key);
				if (navigation) {
					previous.revision.meta = navigation.meta;
					return { revision: previous.revision, meta: navigation.meta, navigated: true };
				}
				const step = tr.steps.findLast((item) => item instanceof MetaStep);
				if (!step) return previous;
				return { revision: step.after, meta: step.after.meta, navigated: false };
			},
		},
		appendTransaction(transactions, before, after) {
			const edits = transactions.filter((tr) => !tr.getMeta(COMPOSER_STRUCTURE));
			if (
				!edits.some((tr) => tr.docChanged) ||
				edits.some((tr) => tr.getMeta(COMPOSER_SYNC) || isHistoryTransaction(tr))
			)
				return null;
			const meta = composerMeta<M>(after);
			const next =
				meta == null ? meta : edit(meta, before.doc, after.doc, changedSource(edits, after));
			if (next === meta && !metaState(after)?.navigated) return null;
			const step = nextRevision(after, next);
			return step && after.tr.step(step);
		},
	});
}

export function composerMetaHistory<M>(edit: MetaEdit<M>) {
	return Extension.create({
		name: "composerMetaHistory",
		addProseMirrorPlugins: () => [composerMetaPlugin(edit)],
	});
}
