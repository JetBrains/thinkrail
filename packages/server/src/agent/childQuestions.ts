import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import { plainText } from "@thinkrail/shared/stripAnsi";
import type { ChildUi, ChildUiRequest } from "pi-delegation";
import { canUseSessionResources } from "./agentSessionManager";
import { createWebUiContext, extUiReachesClient } from "./webUiContext";

interface OpenQuestion {
	isAvailable: () => boolean;
	unreachable: AbortController;
	grace?: ReturnType<typeof setTimeout>;
}
const REACH_GRACE_MS = 60_000;
const open = new Set<OpenQuestion>();

export function trackChildQuestionReach(graceMs = REACH_GRACE_MS): void {
	for (const question of open) {
		if (question.isAvailable()) {
			clearTimeout(question.grace);
			delete question.grace;
		} else
			question.grace ??= setTimeout(() => {
				delete question.grace;
				if (!question.isAvailable()) question.unreachable.abort();
			}, graceMs);
	}
}

const ignore = (): void => {};

export function childQuestions(
	workspaceId: string,
	{ parentSessionId, info, signal }: ChildUiRequest,
): ChildUi {
	const ui = createWebUiContext(parentSessionId);
	const isAvailable = () =>
		!signal().aborted &&
		canUseSessionResources(parentSessionId, workspaceId) &&
		extUiReachesClient(parentSessionId);
	const asker = info.roleName === undefined ? "Subagent" : `Subagent "${info.roleName}"`;
	const titled = (title: unknown) => `${asker}: ${plainText(title)}`;
	const ask = async <T>(
		opts: ExtensionUIDialogOptions | undefined,
		dialog: (opts: ExtensionUIDialogOptions) => Promise<T>,
		unanswered: T,
	): Promise<T> => {
		if (!isAvailable()) return unanswered;
		const question: OpenQuestion = { isAvailable, unreachable: new AbortController() };
		open.add(question);
		const signals = [signal(), question.unreachable.signal, ...(opts?.signal ? [opts.signal] : [])];
		try {
			return await dialog({ ...opts, signal: AbortSignal.any(signals) });
		} finally {
			clearTimeout(question.grace);
			open.delete(question);
		}
	};
	return {
		isAvailable,
		context: {
			...ui,
			select: (title, options, opts) =>
				ask(opts, (bound) => ui.select(titled(title), options, bound), undefined),
			confirm: (title, message, opts) =>
				ask(opts, (bound) => ui.confirm(titled(title), message, bound), false),
			input: (title, placeholder, opts) =>
				ask(opts, (bound) => ui.input(titled(title), placeholder, bound), undefined),
			editor: async () => undefined,
			notify: ignore,
			setStatus: ignore,
			setWidget: ignore,
			setTitle: ignore,
			pasteToEditor: ignore,
			setEditorText: ignore,
		},
	};
}
