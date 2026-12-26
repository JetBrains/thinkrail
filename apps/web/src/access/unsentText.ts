import type { AccessWhoami } from "@thinkrail/contracts";
import { withRestoredDraft } from "@/lib";
import { mayHaveRun, type SendNotice, useAppStore } from "@/store";

const STORAGE_KEY = "thinkrail.unsent-text";

/** A message the page sent and got no answer for. */
export interface UnansweredMessage {
	readonly sessionId: string;
	readonly text: string;
	readonly sentAt: number;
	/** It went out before the connection was lost, so the host may have taken it. */
	readonly mayHaveRun: boolean;
	/** Sent from the Plan page, whose box holds the text until the answer. */
	readonly fromPlan?: boolean;
}

interface UnsentText {
	readonly text: string;
	readonly notice: SendNotice | null;
}

/** Marks what was typed on a chat's Plan page, among the texts of the chats' own message boxes. */
const PLAN = "plan/";

interface Stored {
	/** Whose text it is, so nobody else who signs in to this tab gets it. */
	readonly owner: string;
	readonly chats: Readonly<Record<string, UnsentText>>;
}

/** Null for a person the host does not name: their text could go to somebody else. */
export const ownerOf = (hostId: string, personId: string | undefined): string | null =>
	personId === undefined ? null : `${hostId}/${personId}`;

const isNotice = (value: unknown): value is SendNotice | null => {
	if (value === null) return true;
	const { kind, reason } = (value ?? {}) as { kind?: unknown; reason?: unknown };
	if (kind === "refused") return typeof reason === "string";
	return kind === "unconfirmed" || kind === "unanswered" || kind === "unreachable";
};

const isUnsentText = (value: unknown): value is UnsentText =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as UnsentText).text === "string" &&
	isNotice((value as UnsentText).notice);

const joined = (above: UnsentText | undefined, below: UnsentText): UnsentText =>
	above
		? {
				text: withRestoredDraft(above.text, below.text),
				notice: mayHaveRun(above.notice) ? above.notice : (below.notice ?? above.notice),
			}
		: below;

function read(owner: string): Map<string, UnsentText> {
	try {
		const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as Stored | null;
		if (stored?.owner !== owner) return new Map();
		return new Map(Object.entries(stored.chats).filter(([, chat]) => isUnsentText(chat)));
	} catch {
		return new Map();
	}
}

function save(owner: string, chats: readonly (readonly [string, UnsentText])[]): boolean {
	const stored: Stored = { owner, chats: Object.fromEntries(chats) };
	try {
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
		return true;
	} catch {
		return false;
	}
}

/** The tab's storage is small: the shortest texts first, so one huge text loses only itself. */
function saveWhatFits(owner: string, chats: ReadonlyMap<string, UnsentText>): void {
	const shortestFirst = [...chats].sort(([, a], [, b]) => a.text.length - b.text.length);
	for (let count = 1; count < shortestFirst.length; count += 1) {
		if (!save(owner, shortestFirst.slice(0, count))) return;
	}
}

function write(owner: string, chats: ReadonlyMap<string, UnsentText>): void {
	if (chats.size > 0) {
		if (!save(owner, [...chats])) saveWhatFits(owner, chats);
		return;
	}
	try {
		sessionStorage.removeItem(STORAGE_KEY);
	} catch {}
}

/** As the page goes: keeps each chat's unanswered messages and typed text for this tab. */
export function keepUnsentText(owner: string, unanswered: readonly UnansweredMessage[]): void {
	const { sessions, returnPromptToComposer } = useAppStore.getState();
	const chats = read(owner);
	const add = (sessionId: string, unsent: UnsentText) =>
		chats.set(sessionId, joined(chats.get(sessionId), unsent));
	for (const { sessionId, text, sentAt, mayHaveRun: ran } of unanswered) {
		const notice: SendNotice = { kind: ran ? "unanswered" : "unreachable" };
		if (sessions[sessionId]) {
			returnPromptToComposer(sessionId, { text, attachments: [], sentAt, notice });
		} else add(sessionId, { text, notice });
	}
	for (const [sessionId, chat] of Object.entries(useAppStore.getState().sessions)) {
		if (chat.draft !== "") add(sessionId, { text: chat.draft, notice: chat.sendNotice });
	}
	for (const [sessionId, text] of Object.entries(useAppStore.getState().planDrafts)) {
		const isPending = unanswered.some(
			(message) =>
				message.fromPlan && message.sessionId === sessionId && message.text === text.trim(),
		);
		if (!isPending) add(`${PLAN}${sessionId}`, { text, notice: null });
	}
	write(owner, chats);
}

/**
 * After the page loaded again: puts each chat's text back in its message box once the chat is open. Another tab may
 * have changed who is signed in since whoami, so it waits for the connection to name the same person, else ends.
 */
export function restoreUnsentText({ hostId, principal }: AccessWhoami): () => void {
	const owner = ownerOf(hostId, principal.personId);
	const chats = owner === null ? new Map<string, UnsentText>() : read(owner);
	if (owner === null || chats.size === 0) return () => {};
	const restore = (): void => {
		const { accessPrincipal, sessions, returnPromptToComposer, updatePlanDraft } =
			useAppStore.getState();
		if (accessPrincipal === null) return;
		if (accessPrincipal.personId !== principal.personId) {
			unsubscribe();
			return;
		}
		const ready = [...chats].filter(([key]) => key.startsWith(PLAN) || sessions[key] !== undefined);
		if (ready.length === 0) return;
		for (const [key] of ready) chats.delete(key);
		write(owner, chats);
		if (chats.size === 0) unsubscribe();
		for (const [key, { text, notice }] of ready) {
			if (key.startsWith(PLAN))
				updatePlanDraft(key.slice(PLAN.length), (draft) => withRestoredDraft(text, draft));
			else returnPromptToComposer(key, { text, attachments: [], notice });
		}
	};
	const unsubscribe = useAppStore.subscribe(restore);
	restore();
	return unsubscribe;
}
