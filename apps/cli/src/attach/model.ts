import type {
	AssistantMessage,
	PiEvent,
	Project,
	SessionState,
	SessionStateRecord,
	SessionSummary,
	TranscriptMessage,
	Workspace,
} from "@thinkrail/contracts";
import { isSessionWorking, isTranscriptMessageRole } from "@thinkrail/contracts";

export const ASK_USER_QUESTION_TOOL = "ask_user_question";

export type ChatStatus = "needs input" | "working" | "failed" | "interrupted" | "done";

const URGENCY: readonly ChatStatus[] = ["needs input", "working", "failed", "interrupted", "done"];

export function chatStatus(state: SessionState | undefined): ChatStatus {
	if (!state) return "done";
	if (state.needsInput) return "needs input";
	if (isSessionWorking(state)) return "working";
	const outcome = state.completion?.outcome;
	return outcome === "failed" || outcome === "interrupted" ? outcome : "done";
}

/** The most urgent status among `statuses`, or null for none. */
export function rollupStatus(statuses: Iterable<ChatStatus>): ChatStatus | null {
	let best: number | null = null;
	for (const status of statuses) {
		const rank = URGENCY.indexOf(status);
		if (best === null || rank < best) best = rank;
	}
	return best === null ? null : (URGENCY[best] ?? null);
}

export interface ChatEntry {
	readonly sessionId: string;
	readonly title: string;
	readonly status: ChatStatus;
	readonly unread: boolean;
}

type Titled = { title?: string; firstPrompt?: string } | undefined;

/** A chat's name: its title, else its first prompt, the host's record first, then its summary. */
export function chatTitle(record: Titled, summary?: Titled): string {
	const title = record?.title ?? summary?.title;
	const firstPrompt = record?.firstPrompt ?? summary?.firstPrompt;
	return title?.trim() || firstPrompt?.trim() || "New chat";
}

/** A workspace's chats, newest first, with their state from the host's records. */
export function chatEntries(
	summaries: readonly SessionSummary[],
	states: ReadonlyMap<string, SessionStateRecord>,
): ChatEntry[] {
	return [...summaries]
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.map((summary) => {
			const record = states.get(summary.sessionId);
			const state = record?.state ?? summary.state;
			return {
				sessionId: summary.sessionId,
				title: chatTitle(record, summary),
				status: chatStatus(state),
				unread: state?.completionUnread === true,
			};
		});
}

export interface Transcript {
	readonly messages: readonly TranscriptMessage[];
	/** The assistant message being streamed: the host's latest snapshot of it. */
	readonly streaming: AssistantMessage | null;
}

export const EMPTY_TRANSCRIPT: Transcript = { messages: [], streaming: null };

function assistantSnapshot(event: Extract<PiEvent, { type: "message_update" }>) {
	const update = event.assistantMessageEvent;
	if ("partial" in update) return update.partial;
	if (update.type === "done") return update.message;
	return update.type === "error" ? update.error : null;
}

/** Folds one of the chat's events into its transcript; streamed text renders from snapshots. */
export function applyPiEvent(transcript: Transcript, event: PiEvent): Transcript {
	switch (event.type) {
		case "message_start":
			return event.message.role === "assistant"
				? { ...transcript, streaming: event.message }
				: transcript;
		case "message_update": {
			const snapshot = assistantSnapshot(event);
			return snapshot ? { ...transcript, streaming: snapshot } : transcript;
		}
		case "message_end": {
			const { message } = event;
			if (!isTranscriptMessageRole(message.role)) return transcript;
			return {
				messages: [...transcript.messages, message as TranscriptMessage],
				streaming: message.role === "assistant" ? null : transcript.streaming,
			};
		}
		case "agent_settled":
			return transcript.streaming ? { ...transcript, streaming: null } : transcript;
		default:
			return transcript;
	}
}

/** Which preview an option shows, as its answer names it to the tool. */
export interface OptionPreview {
	readonly preview?: string;
	readonly previewFile?: string;
	readonly previewBefore?: string;
}

export interface QuestionOption {
	readonly label: string;
	readonly description: string;
	readonly shown?: OptionPreview;
}

export interface Question {
	readonly question: string;
	readonly header: string;
	readonly options: readonly QuestionOption[];
	readonly multiSelect: boolean;
}

export interface PendingQuestion {
	readonly toolCallId: string;
	/** Tells this call from another one: some models use the same call id again. */
	readonly occurrence: string;
	readonly questions: readonly Question[];
}

function optionPreview(option: Record<string, unknown>): OptionPreview | null {
	const { preview, previewFile, previewBefore } = option;
	if (typeof previewFile === "string" && previewFile) {
		return {
			previewFile,
			...(typeof previewBefore === "string" && previewBefore ? { previewBefore } : {}),
		};
	}
	return typeof preview === "string" && preview ? { preview } : null;
}

function parseQuestions(args: unknown): Question[] | null {
	const questions = (args as { questions?: unknown } | null)?.questions;
	if (!Array.isArray(questions) || questions.length === 0) return null;
	const parsed: Question[] = [];
	for (const item of questions) {
		const { question, header, options, multiSelect } = (item ?? {}) as Record<string, unknown>;
		if (typeof question !== "string" || !Array.isArray(options)) return null;
		const choices: QuestionOption[] = [];
		for (const option of options) {
			const fields = (option ?? {}) as Record<string, unknown>;
			const { label, description } = fields;
			if (typeof label !== "string") return null;
			const shown = optionPreview(fields);
			choices.push({
				label,
				description: typeof description === "string" ? description : "",
				...(shown ? { shown } : {}),
			});
		}
		parsed.push({
			question,
			header: typeof header === "string" ? header : "",
			options: choices,
			multiSelect: multiSelect === true,
		});
	}
	return parsed;
}

function askCallIn(
	transcript: Transcript,
	toolCallId: string,
): { readonly args: unknown; readonly occurrence: string } | null {
	const assistants = [
		...(transcript.streaming ? [transcript.streaming] : []),
		...[...transcript.messages].reverse(),
	];
	for (const message of assistants) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type === "toolCall" && block.id === toolCallId) {
				return block.name === ASK_USER_QUESTION_TOOL
					? { args: block.arguments, occurrence: `${message.timestamp}:${toolCallId}` }
					: null;
			}
		}
	}
	return null;
}

/** The `ask_user_question` call the chat waits on, read from the call in its transcript. */
export function pendingQuestion(
	state: SessionState | undefined,
	transcript: Transcript,
): PendingQuestion | null {
	const needs = state?.needsInput;
	if (needs?.kind !== "tool-response") return null;
	const { toolCallId } = needs;
	const call = askCallIn(transcript, toolCallId);
	const questions = parseQuestions(call?.args);
	return call && questions ? { toolCallId, occurrence: call.occurrence, questions } : null;
}

/** One answer as the ask_user_question tool reads it. */
export interface AskAnswer extends OptionPreview {
	readonly questionIndex: number;
	readonly question: string;
	readonly kind: "option" | "custom" | "multi";
	readonly answer: string | null;
	readonly selected?: readonly string[];
}

export interface AskResult {
	readonly answers: readonly AskAnswer[];
	readonly cancelled: boolean;
}

/** Answering a pending question card, one question at a time. */
export interface QuestionFlow {
	readonly pending: PendingQuestion;
	readonly index: number;
	readonly answers: readonly AskAnswer[];
	/** A multi-select question's ticked options. */
	readonly ticked: readonly number[];
	/** Typing the current question's own answer (Other). */
	readonly typing: boolean;
	readonly sent: boolean;
}

export type AnswerChoice =
	| { readonly kind: "option"; readonly index: number }
	| { readonly kind: "ticked" }
	| { readonly kind: "other"; readonly text: string };

export function startFlow(pending: PendingQuestion): QuestionFlow {
	return { pending, index: 0, answers: [], ticked: [], typing: false, sent: false };
}

export function currentQuestion(flow: QuestionFlow): Question | null {
	return flow.pending.questions[flow.index] ?? null;
}

export function toggleTick(flow: QuestionFlow, option: number): QuestionFlow {
	return {
		...flow,
		ticked: flow.ticked.includes(option)
			? flow.ticked.filter((index) => index !== option)
			: [...flow.ticked, option].sort((a, b) => a - b),
	};
}

export function setTyping(flow: QuestionFlow, typing: boolean): QuestionFlow {
	return { ...flow, typing };
}

const tickedLabels = (flow: QuestionFlow, question: Question): string[] =>
	flow.ticked.flatMap((index) => question.options[index]?.label ?? []);

/** Records the current question's answer and moves to the next; an unusable choice changes nothing. */
export function answerQuestion(flow: QuestionFlow, choice: AnswerChoice): QuestionFlow {
	const question = currentQuestion(flow);
	if (!question || flow.sent) return flow;
	const base = { questionIndex: flow.index, question: question.question };
	let answer: AskAnswer;
	if (choice.kind === "other") {
		const text = choice.text.trim();
		if (!text) return flow;
		answer = question.multiSelect
			? { ...base, kind: "multi", answer: text, selected: tickedLabels(flow, question) }
			: { ...base, kind: "custom", answer: text };
	} else if (choice.kind === "ticked") {
		const selected = tickedLabels(flow, question);
		if (selected.length === 0) return flow;
		answer = { ...base, kind: "multi", answer: null, selected };
	} else {
		const option = question.options[choice.index];
		if (!option) return flow;
		answer = question.multiSelect
			? { ...base, kind: "multi", answer: null, selected: [option.label] }
			: { ...base, kind: "option", answer: option.label, ...option.shown };
	}
	return {
		...flow,
		index: flow.index + 1,
		answers: [...flow.answers, answer],
		ticked: [],
		typing: false,
	};
}

/** The tool's response once every question is answered, else null. */
export function flowResult(flow: QuestionFlow): AskResult | null {
	return flow.index >= flow.pending.questions.length
		? { answers: flow.answers, cancelled: false }
		: null;
}

/** A sent text that came back to its composer; `order` counts that composer's sends. */
export interface ReturnedText {
	readonly order: number;
	readonly text: string;
}

const joinTexts = (texts: readonly ReturnedText[]): string =>
	texts.map(({ text }) => text).join("\n");

/** Puts `failed` into a draft, among the texts that came back before it and ahead of what was typed since. */
export function withReturned(
	draft: string,
	returned: readonly ReturnedText[],
	failed: ReturnedText,
): { readonly draft: string; readonly returned: readonly ReturnedText[] } {
	const before = joinTexts(returned);
	const untouched = returned.length > 0 && `${draft}\n`.startsWith(`${before}\n`);
	const typed = untouched ? draft.slice(before.length + 1) : draft;
	const next = [...(untouched ? returned : []), failed].sort((a, b) => a.order - b.order);
	return { draft: [joinTexts(next), typed].filter(Boolean).join("\n"), returned: next };
}

/** Why one submission was not taken. */
export interface SendNotice {
	readonly by: "message" | "answer";
	readonly text: string;
}

const COMPACT_OVER = 50_000;
const SHOWN_EDGE = 500;
/** What the editor shows for its first paste, and replaces with that paste wherever its text has it. */
const PASTE_MARKER = "[paste #1";

/** A place near `at` that splits no character and before which an editor adds no space to a pasted path. */
const cutAt = (text: string, at: number): number =>
	/^(?:\w[/~.]|[\uD800-\uDBFF][\uDC00-\uDFFF])/.test(text.slice(at - 1, at + 1)) ? at + 1 : at;

/** A long draft as its two ends and what an editor holds as one paste between them; null for a short one. */
export function compactDraft(
	draft: string,
): { readonly start: string; readonly pasted: string; readonly end: string } | null {
	if (draft.length <= COMPACT_OVER) return null;
	const from = cutAt(draft, SHOWN_EDGE);
	const to = cutAt(draft, draft.length - SHOWN_EDGE);
	const start = draft.slice(0, from);
	const end = draft.slice(to);
	return [start, end].some((shown) => shown.includes(PASTE_MARKER))
		? { start: "", pasted: draft, end: "" }
		: { start, pasted: draft.slice(from, to), end };
}

export type Screen =
	| { readonly kind: "projects" }
	| { readonly kind: "workspaces"; readonly project: Project }
	| { readonly kind: "chats"; readonly project: Project; readonly workspace: Workspace }
	| {
			readonly kind: "chat";
			readonly project: Project;
			readonly workspace: Workspace;
			readonly sessionId: string;
	  };

export interface AttachState {
	readonly host: string;
	readonly connection: "connecting" | "open" | "closed";
	/** Why the connection is down, or the last request that failed. */
	readonly notice: string | null;
	/** Per chat, why texts sent there were given back: one notice per submission. */
	readonly sendNotices: ReadonlyMap<string, readonly SendNotice[]>;
	readonly projects: readonly Project[];
	readonly workspaces: readonly Workspace[];
	readonly chats: readonly SessionSummary[];
	readonly states: ReadonlyMap<string, SessionStateRecord>;
	readonly screen: Screen;
	readonly transcript: Transcript;
	/** False until the attached chat's transcript is read; its events wait for that. */
	readonly hydrated: boolean;
	readonly flow: QuestionFlow | null;
}

export function initialState(host: string): AttachState {
	return {
		host,
		connection: "connecting",
		notice: null,
		sendNotices: new Map(),
		projects: [],
		workspaces: [],
		chats: [],
		states: new Map(),
		screen: { kind: "projects" },
		transcript: EMPTY_TRANSCRIPT,
		hydrated: false,
		flow: null,
	};
}

export function attachedSessionId(state: AttachState): string | null {
	return state.screen.kind === "chat" ? state.screen.sessionId : null;
}

export function attachedState(state: AttachState): SessionState | undefined {
	const sessionId = attachedSessionId(state);
	return sessionId ? state.states.get(sessionId)?.state : undefined;
}

/** What the composer does with a message now: steer a working chat, else prompt it. */
export function attachedVerb(state: AttachState): "prompt" | "steer" {
	return chatStatus(attachedState(state)) === "working" ? "steer" : "prompt";
}

/** Keeps the question flow in step with what the attached chat waits on. */
export function syncFlow(state: AttachState): AttachState {
	const pending = state.hydrated ? pendingQuestion(attachedState(state), state.transcript) : null;
	if (!pending) return state.flow ? { ...state, flow: null } : state;
	if (state.flow?.pending.occurrence === pending.occurrence) return state;
	return { ...state, flow: startFlow(pending) };
}

export function withRecord(state: AttachState, record: SessionStateRecord): AttachState {
	const states = new Map(state.states);
	states.set(record.sessionId, record);
	return syncFlow({ ...state, states });
}

export const sendNoticesOf = (state: AttachState, sessionId: string): readonly SendNotice[] =>
	state.sendNotices.get(sessionId) ?? [];

/** Drops the chat's `superseded` notices and adds `added`; any other notice there stays. */
export function withSendNotices(
	state: AttachState,
	sessionId: string,
	superseded: readonly SendNotice[],
	added: SendNotice | null = null,
): AttachState {
	if (superseded.length === 0 && !added) return state;
	const kept = sendNoticesOf(state, sessionId).filter((notice) => !superseded.includes(notice));
	const next = added ? [...kept, added] : kept;
	const sendNotices = new Map(state.sendNotices);
	if (next.length === 0) sendNotices.delete(sessionId);
	else sendNotices.set(sessionId, next);
	return { ...state, sendNotices };
}

function withoutRecords(
	state: AttachState,
	gone: (record: SessionStateRecord) => boolean,
): AttachState {
	const kept = [...state.states].filter(([, record]) => !gone(record));
	return kept.length === state.states.size ? state : syncFlow({ ...state, states: new Map(kept) });
}

export function withoutChat(state: AttachState, sessionId: string): AttachState {
	const chats = state.chats.filter((chat) => chat.sessionId !== sessionId);
	return withoutRecords({ ...state, chats }, (record) => record.sessionId === sessionId);
}

export function withoutWorkspace(state: AttachState, workspaceId: string): AttachState {
	const workspaces = state.workspaces.filter((workspace) => workspace.id !== workspaceId);
	const chats = state.chats.filter((chat) => chat.workspaceId !== workspaceId);
	return withoutRecords(
		{ ...state, workspaces, chats },
		(record) => record.workspaceId === workspaceId,
	);
}

export function withEvent(state: AttachState, sessionId: string, event: PiEvent): AttachState {
	if (attachedSessionId(state) !== sessionId || !state.hydrated) return state;
	return syncFlow({ ...state, transcript: applyPiEvent(state.transcript, event) });
}
