import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Step, StepResult } from "@tiptap/pm/transform";

export const COMPOSER_SYNC = "composerSync";
const key = new PluginKey("composerMeta");
const navigated = new WeakMap<PMNode, unknown>();

export function composerMeta<M>(state: EditorState): M {
	return key.getState(state);
}

class MetaStep extends Step {
	readonly before: unknown;
	readonly after: unknown;

	constructor(before: unknown, after: unknown) {
		super();
		this.before = before;
		this.after = after;
	}
	apply(doc: PMNode) {
		return StepResult.ok(doc);
	}
	invert(doc: PMNode) {
		return new MetaStep(this.after, navigated.has(doc) ? navigated.get(doc) : this.before);
	}
	map() {
		return this;
	}
	toJSON() {
		throw new Error("Composer history is local to the mounted editor");
	}
}

export function withComposerMeta<M>(state: EditorState, tr: Transaction, meta: M): Transaction {
	const previous = composerMeta<M>(state);
	if (previous === meta && !(tr.docChanged && navigated.has(state.doc))) return tr;
	return tr.docChanged ? tr.step(new MetaStep(previous, meta)) : tr.setMeta(key, { meta });
}

type MetaEdit<M> = (meta: NonNullable<M>, before: PMNode, after: PMNode, head: number) => M;

export function composerMetaPlugin<M>(edit: MetaEdit<M>): Plugin {
	return new Plugin({
		key,
		state: {
			init: () => null,
			apply(tr, previous) {
				const navigation = tr.getMeta(key);
				if (navigation) {
					navigated.set(tr.doc, navigation.meta);
					return navigation.meta;
				}
				const step = tr.steps.findLast((item) => item instanceof MetaStep);
				if (!step) return previous;
				if (isHistoryTransaction(tr)) navigated.set(tr.doc, step.after);
				return step.after;
			},
		},
		appendTransaction(transactions, before, after) {
			if (
				!transactions.some((tr) => tr.docChanged) ||
				transactions.some((tr) => tr.getMeta(COMPOSER_SYNC) || isHistoryTransaction(tr))
			)
				return null;
			const meta = composerMeta<M>(after);
			const next = meta == null ? meta : edit(meta, before.doc, after.doc, after.selection.from);
			if (next === meta && !navigated.has(before.doc)) return null;
			return after.tr.step(new MetaStep(meta, next));
		},
	});
}

export function composerMetaHistory<M>(edit: MetaEdit<M>) {
	return Extension.create({
		name: "composerMetaHistory",
		addProseMirrorPlugins: () => [composerMetaPlugin(edit)],
	});
}
