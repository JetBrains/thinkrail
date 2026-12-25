import { basename, dirname } from "node:path";
import type {
	ExtensionError,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
} from "@earendil-works/pi-coding-agent";
import type { ExtUiRequest, ExtUiResponse, ProviderWarning } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { plainText, stripAnsi } from "@thinkrail/shared/stripAnsi";
import { plainTextTheme } from "./plainTextTheme";

/** Clients matching the protocol version bounds; absent means every client. */
export interface ExtUiAudience {
	belowProtocol?: number;
	atLeastProtocol?: number;
}
type ExtUiPublisher = (request: ExtUiRequest, audience?: ExtUiAudience) => void;

let publish: ExtUiPublisher = () => {};
export function setExtUiPublisher(fn: ExtUiPublisher): void {
	publish = fn;
}

let stateChanged: (sessionId: string) => void = () => {};
export function setExtUiStateChanged(fn: (sessionId: string) => void): void {
	stateChanged = fn;
}

let seq = 0;
const nextId = (): string => `extui_${++seq}`;

type NotifyInterceptor = (message: string, level: "info" | "warning" | "error") => boolean;
const interceptors = new Map<string, Set<NotifyInterceptor>>();

export function interceptExtUiNotify(
	sessionId: string,
	interceptor: NotifyInterceptor,
): () => void {
	const set = interceptors.get(sessionId) ?? new Set<NotifyInterceptor>();
	set.add(interceptor);
	interceptors.set(sessionId, set);
	return () => {
		set.delete(interceptor);
		if (set.size === 0 && interceptors.get(sessionId) === set) interceptors.delete(sessionId);
	};
}

function intercepted(sessionId: string, message: string, level: "info" | "warning" | "error") {
	for (const interceptor of interceptors.get(sessionId) ?? []) {
		if (interceptor(message, level)) return true;
	}
	return false;
}

type DialogRequest = Extract<ExtUiRequest, { kind: "select" | "confirm" | "input" | "editor" }>;

interface Pending {
	sessionId: string;
	request: DialogRequest;
	finish: (value: string | boolean | null, dismiss: boolean) => void;
}
const pending = new Map<string, Pending>();

export function resolveExtUi(response: ExtUiResponse): void {
	pending.get(response.id)?.finish(response.value, false);
}

/** The session a pending extension dialog belongs to, by dialog id. */
export function extUiSessionId(id: string): string | undefined {
	return pending.get(id)?.sessionId;
}

/** A pending extension dialog by id: what a reply needs to be checked against. */
export function pendingExtUiRequest(id: string): DialogRequest | undefined {
	return pending.get(id)?.request;
}

/** Captures the dialogs open now; the returned call dismisses those and no later one. */
export function captureExtUiDialogs(sessionId: string): () => void {
	const open = [...pending.values()].filter((entry) => entry.sessionId === sessionId);
	return () => {
		for (const entry of open) entry.finish(null, true);
	};
}

export function cancelExtUiForSession(sessionId: string): void {
	captureExtUiDialogs(sessionId)();
}

export function pendingExtUiDialog(sessionId: string): DialogRequest | null {
	for (const entry of pending.values()) {
		if (entry.sessionId === sessionId) return entry.request;
	}
	return null;
}

export function notifyExtUi(
	sessionId: string,
	message: string,
	level: "info" | "warning" | "error",
	audience?: ExtUiAudience,
): void {
	publish(
		{ id: nextId(), sessionId, kind: "notify", message: stripAnsi(message), level },
		audience,
	);
}

export function publishSessionNotice(sessionId: string, notice: ProviderWarning): void {
	publish({ id: nextId(), sessionId, kind: "notice", notice });
}

const MAX_EXTENSION_ERROR_CHARS = 500;
const ANONYMOUS_ENTRYPOINTS = new Set(["SKILL.md", "index.ts", "index.js"]);

function extensionName(extensionPath: string): string {
	const file = basename(extensionPath);
	if (!ANONYMOUS_ENTRYPOINTS.has(file)) return file || extensionPath;
	return basename(dirname(extensionPath)) || file;
}

export function notifyExtensionError(sessionId: string, error: ExtensionError): void {
	const plain = stripAnsi(error.error);
	const cause =
		plain.length > MAX_EXTENSION_ERROR_CHARS
			? `${plain.slice(0, MAX_EXTENSION_ERROR_CHARS)}…`
			: plain;
	notifyExtUi(
		sessionId,
		`Extension ${extensionName(error.extensionPath)} failed on ${error.event}: ${cause}`,
		"error",
	);
}

function bridgeDialog(
	sessionId: string,
	request: DialogRequest,
	opts?: ExtensionUIDialogOptions,
): Promise<string | boolean | null> {
	return new Promise((resolve) => {
		const { id } = request;
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const finish = (value: string | boolean | null, dismiss: boolean): void => {
			if (settled) return;
			settled = true;
			pending.delete(id);
			stateChanged(sessionId);
			if (timer) clearTimeout(timer);
			opts?.signal?.removeEventListener("abort", onAbort);
			if (dismiss) publish({ id, sessionId, kind: "dismiss" });
			resolve(value);
		};
		const onAbort = (): void => finish(null, true);
		pending.set(id, { sessionId, request, finish });
		stateChanged(sessionId);
		if (opts?.signal) {
			if (opts.signal.aborted) return finish(null, true);
			opts.signal.addEventListener("abort", onAbort, { once: true });
		}
		if (typeof opts?.timeout === "number")
			timer = setTimeout(() => finish(null, true), opts.timeout);
		publish(request);
	});
}

export async function selectForToolCall(
	sessionId: string,
	call: { toolCallId: string; toolInput: Record<string, unknown> } & Pick<
		DialogRequest,
		"answerAccess" | "guestApproval"
	>,
	title: string,
	options: string[],
	opts?: ExtensionUIDialogOptions,
): Promise<string | undefined> {
	const v = await bridgeDialog(
		sessionId,
		{ id: nextId(), sessionId, kind: "select", title: stripAnsi(title), options, ...call },
		opts,
	);
	return typeof v === "string" ? v : undefined;
}

export function createWebUiContext(
	sessionId: string,
	currentToolCall: () => string | undefined = () => undefined,
): ExtensionUIContext {
	const anchor = (): { toolCallId?: string } => {
		const toolCallId = currentToolCall();
		return toolCallId ? { toolCallId } : {};
	};
	const dialog = (request: DialogRequest, opts?: ExtensionUIDialogOptions) =>
		bridgeDialog(sessionId, { ...request, ...anchor() }, opts);

	return {
		async select(title, options, opts) {
			const passed = Array.isArray(options)
				? Array.from({ length: options.length }, (_, i): unknown => options[i]).filter(
						(option): option is string => typeof option === "string",
					)
				: [];
			if (passed.length === 0) return undefined;
			const shown = passed.map(stripAnsi);
			const v = await dialog(
				{ id: nextId(), sessionId, kind: "select", title: plainText(title), options: shown },
				opts,
			);
			if (typeof v !== "string") return undefined;
			return passed[shown.indexOf(v)] ?? v;
		},
		async confirm(title, message, opts) {
			return (
				(await dialog(
					{
						id: nextId(),
						sessionId,
						kind: "confirm",
						title: plainText(title),
						message: plainText(message),
					},
					opts,
				)) === true
			);
		},
		async input(title, placeholder, opts) {
			const hint = plainText(placeholder);
			const v = await dialog(
				{
					id: nextId(),
					sessionId,
					kind: "input",
					title: plainText(title),
					...(hint ? { placeholder: hint } : {}),
				},
				opts,
			);
			return typeof v === "string" ? v : undefined;
		},
		async editor(title, prefill) {
			const draft = plainText(prefill);
			const v = await dialog({
				id: nextId(),
				sessionId,
				kind: "editor",
				title: plainText(title),
				...(draft ? { prefill: draft } : {}),
			});
			return typeof v === "string" ? v : undefined;
		},
		notify(message, type) {
			if (typeof message !== "string") return;
			const level = type ?? "info";
			const text = stripAnsi(message);
			if (intercepted(sessionId, text, level)) return;
			publish({ id: nextId(), sessionId, kind: "notify", message: text, level });
		},
		setStatus(key, text) {
			publish({
				id: nextId(),
				sessionId,
				kind: "setStatus",
				key,
				text: typeof text === "string" ? stripAnsi(text) : null,
			});
		},
		setWidget(key, content) {
			publish({
				id: nextId(),
				sessionId,
				kind: "setWidget",
				key,
				content: Array.isArray(content)
					? Array.from({ length: content.length }, (_, i) => plainText(content[i]))
					: null,
			});
		},
		setTitle(title) {
			publish({ id: nextId(), sessionId, kind: "setTitle", title: plainText(title) });
		},
		pasteToEditor(text) {
			if (typeof text !== "string") return;
			publish({ id: nextId(), sessionId, kind: "pasteToEditor", text: stripAnsi(text) });
		},
		setEditorText(text) {
			if (typeof text !== "string") return;
			publish({ id: nextId(), sessionId, kind: "setEditorText", text: stripAnsi(text) });
		},

		onTerminalInput: () => () => {},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setFooter: () => {},
		setHeader: () => {},
		async custom() {
			throw new CodedError(
				"EXTENSION_UI_UNSUPPORTED",
				"ctx.ui.custom() requires a terminal UI. In ThinkRail, use ui.select(), ui.confirm(), ui.input(), or ui.editor() instead.",
			);
		},
		getEditorText: () => "",
		addAutocompleteProvider: () => {},
		setEditorComponent: () => {},
		getEditorComponent: () => undefined,
		theme: plainTextTheme,
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: true }),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
	} satisfies ExtensionUIContext;
}
