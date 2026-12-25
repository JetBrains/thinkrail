import {
	type Component,
	Container,
	Editor,
	type EditorTheme,
	matchesKey,
	type SelectItem,
	SelectList,
	type SelectListTheme,
	type Terminal,
	TuiMainScreen,
} from "@earendil-works/pi-tui";
import type { AttachController } from "./controller";
import {
	type AttachState,
	compactDraft,
	type QuestionFlow,
	type ReturnedText,
	withReturned,
} from "./model";
import {
	chatItems,
	DONE,
	footerLines,
	headerLines,
	interruptedLines,
	NEW_CHAT,
	OTHER,
	projectItems,
	questionItems,
	questionLines,
	style,
	transcriptLines,
	workspaceItems,
} from "./render";

class Lines implements Component {
	readonly draw: (width: number) => string[];

	constructor(draw: (width: number) => string[]) {
		this.draw = draw;
	}

	render(width: number): string[] {
		return this.draw(width);
	}

	invalidate(): void {}
}

const listTheme: SelectListTheme = {
	selectedPrefix: (text) => style.cyan(text),
	selectedText: (text) => style.bold(text),
	description: (text) => text,
	scrollInfo: (text) => style.dim(text),
	noMatch: (text) => style.dim(text),
};

const editorTheme: EditorTheme = { borderColor: (text) => style.dim(text), selectList: listTheme };

export interface AttachTui {
	/** Resolves once the person detached (Ctrl+C) or `stop` was called. */
	readonly done: Promise<void>;
	stop(): void;
}

interface ListSlot {
	key: string;
	list: SelectList | null;
}

function listFor(
	slot: ListSlot,
	key: string,
	items: SelectItem[],
	maxVisible: number,
	onSelect: (item: SelectItem) => void,
): SelectList {
	const signature = `${key}\n${JSON.stringify(items)}`;
	if (slot.list && slot.key === signature) return slot.list;
	const previous =
		slot.key.split("\n")[0] === key ? slot.list?.getSelectedItem()?.value : undefined;
	const list = new SelectList(items, maxVisible, listTheme);
	const keep = items.findIndex((item) => item.value === previous);
	if (keep > 0) list.setSelectedIndex(keep);
	list.onSelect = onSelect;
	slot.list = list;
	slot.key = signature;
	return list;
}

function emptyText(state: AttachState): string {
	if (state.connection !== "open") return "";
	return state.screen.kind === "projects"
		? "No open projects on this host; open one in ThinkRail."
		: "Nothing here yet.";
}

/** Keeps the middle of a long draft as one paste: the editor lays out every character of a long line on each edit. */
function putDraft(editor: Editor, draft: string): void {
	const compact = compactDraft(draft);
	editor.setText(compact ? compact.start : draft);
	if (!compact) return;
	editor.handleInput(`\x1b[200~${compact.pasted}\x1b[201~`);
	editor.insertTextAtCursor(compact.end);
}

/** Runs the attach client in `terminal` until the person detaches. */
export function startAttachTui(controller: AttachController, terminal: Terminal): AttachTui {
	const tui = new TuiMainScreen(terminal);
	tui.setClearOnShrink(true);
	const body = new Container();
	tui.addChild(new Lines((width) => headerLines(controller.state, width)));
	tui.addChild(body);
	tui.addChild(new Lines((width) => ["", ...footerLines(controller.state, width)]));

	const transcript = new Lines((width) => [
		...transcriptLines(controller.state.transcript, width),
		...interruptedLines(controller.state, width),
	]);
	const question = new Lines((width) =>
		controller.state.flow ? ["", ...questionLines(controller.state.flow, width)] : [],
	);
	const empty = new Lines((width) => [style.dim(emptyText(controller.state).slice(0, width))]);
	const editors = new Map<string, Editor>();
	const editorFor = (key: string, submit: (text: string) => Promise<boolean>): Editor => {
		const known = editors.get(key);
		if (known) return known;
		const editor = new Editor(tui, editorTheme);
		let sends = 0;
		let returned: readonly ReturnedText[] = [];
		editor.onSubmit = async (text) => {
			const order = sends;
			sends += 1;
			returned = [];
			if (!text || (await submit(text))) return;
			const restored = withReturned(editor.getExpandedText(), returned, { order, text });
			returned = restored.returned;
			putDraft(editor, restored.draft);
			tui.requestRender();
		};
		editors.set(key, editor);
		return editor;
	};
	const composerFor = (sessionId: string, flow: QuestionFlow | null): Editor => {
		if (!flow) return editorFor(sessionId, controller.send);
		const call = `${sessionId}\n${flow.pending.occurrence}\n`;
		for (const key of editors.keys()) {
			if (key.startsWith(`${sessionId}\n`) && !key.startsWith(call)) editors.delete(key);
		}
		return flow.typing
			? editorFor(`${call}${flow.index}`, controller.answerOther)
			: editorFor(sessionId, controller.send);
	};
	const lists: ListSlot = { key: "", list: null };
	const answers: ListSlot = { key: "", list: null };
	const visible = (): number => Math.max(5, terminal.rows - 6);
	let focused: Component | null = null;

	const focus = (component: Component): void => {
		if (focused === component) return;
		focused = component;
		tui.setFocus(component);
	};

	const listScreen = (state: AttachState): SelectList | null => {
		const { screen } = state;
		if (screen.kind === "chat") return null;
		const items =
			screen.kind === "projects"
				? projectItems(state)
				: screen.kind === "workspaces"
					? workspaceItems(state)
					: chatItems(state);
		if (items.length === 0) return null;
		const key =
			screen.kind === "projects"
				? "projects"
				: screen.kind === "workspaces"
					? `workspaces:${screen.project.id}`
					: `chats:${screen.workspace.id}`;
		return listFor(lists, key, items, visible(), (item) => {
			if (screen.kind === "projects") void controller.openProject(item.value);
			else if (screen.kind === "workspaces") void controller.openWorkspace(item.value);
			else if (item.value === NEW_CHAT) void controller.newChat();
			else void controller.openChat(item.value);
		});
	};

	const layout = (state: AttachState): void => {
		body.clear();
		if (state.screen.kind !== "chat") {
			const list = listScreen(state);
			body.addChild(list ?? empty);
			if (list) focus(list);
		} else {
			body.addChild(transcript);
			const { flow } = state;
			const editor = composerFor(state.screen.sessionId, flow);
			const items = flow ? questionItems(flow) : [];
			if (flow) body.addChild(question);
			if (flow && items.length > 0) {
				const list = listFor(
					answers,
					`${flow.pending.occurrence}:${flow.index}`,
					items,
					visible(),
					(item) => {
						if (item.value === OTHER) controller.typeOther(true);
						else if (item.value === DONE) void controller.finishTicked();
						else void controller.chooseOption(Number(item.value));
					},
				);
				body.addChild(list);
				if (!flow.typing) focus(list);
			}
			body.addChild(new Lines(() => [""]));
			body.addChild(editor);
			if (!flow || flow.typing || items.length === 0) focus(editor);
		}
		tui.requestRender();
	};

	const finished = Promise.withResolvers<void>();
	let stopped = false;
	const stop = (): void => {
		if (stopped) return;
		stopped = true;
		unsubscribe();
		tui.stop();
		controller.close();
		finished.resolve();
	};

	const unsubscribe = controller.subscribe(layout);
	tui.addInputListener((data) => {
		if (matchesKey(data, "ctrl+c")) {
			stop();
			return { consume: true };
		}
		if (!matchesKey(data, "escape")) return undefined;
		const { state } = controller;
		if (state.screen.kind === "projects") return undefined;
		if (state.flow?.typing) controller.typeOther(false);
		else controller.back();
		return { consume: true };
	});
	layout(controller.state);
	tui.start();
	return { done: finished.promise, stop };
}
