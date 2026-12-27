import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { MessageAuthor, TranscriptMessage } from "@thinkrail/contracts";
import { type GuestDriver, guestsDriving } from "./guestPolicy";

/** The pi custom entry that names who sent a message or answered a question; it never reaches the model. */
export const AUTHOR_ENTRY = "thinkrail-author";

/** The pi custom entry that lists a chat's guest drivers whenever they change, for the host that opens it next. */
export const GUESTS_ENTRY = "thinkrail-guests";

/** Whose send or answer the host hands to a session. */
export interface SessionSender {
	readonly author?: MessageAuthor;
	/** The people behind it who may not run commands in the chat: the work that follows needs the owner for what leaves it. */
	readonly guests: readonly GuestDriver[];
}

/** Every way into a turn names its sender; `"host"` is the host's own message, which nobody's text is behind. */
export type TurnSender = SessionSender | "host";

export function withGuests(sender: TurnSender, guests: readonly GuestDriver[]): TurnSender {
	if (guests.length === 0) return sender;
	return sender === "host" ? { guests } : { ...sender, guests: [...sender.guests, ...guests] };
}

/** The sender of the host's own message that carries on the work of `sessionId` elsewhere or later. */
export const carriedSender = (sessionId: string): TurnSender =>
	withGuests("host", guestsDriving(sessionId));

/** What `thinkrail-author` holds: the author and the user message (`messageAt`) or answer (`toolCallId`). */
export interface AuthorEntryData extends MessageAuthor {
	readonly messageAt?: number;
	readonly toolCallId?: string;
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function authorOf(data: unknown): (MessageAuthor & AuthorEntryData) | null {
	if (typeof data !== "object" || data === null) return null;
	const record = data as Record<string, unknown>;
	if (!isText(record.personId) || typeof record.name !== "string") return null;
	return {
		personId: record.personId,
		name: record.name,
		...(isText(record.deviceId) ? { deviceId: record.deviceId } : {}),
		...(isText(record.device) ? { device: record.device } : {}),
		...(typeof record.messageAt === "number" ? { messageAt: record.messageAt } : {}),
		...(isText(record.toolCallId) ? { toolCallId: record.toolCallId } : {}),
	};
}

const authorOnly = ({ messageAt: _at, toolCallId: _call, ...author }: AuthorEntryData) =>
	author satisfies MessageAuthor;

/** The entry data that attributes a user message to `author`. */
export function messageAuthorEntry(author: MessageAuthor, messageAt: number): AuthorEntryData {
	return { ...author, messageAt };
}

/** The entry data that attributes the answer to `toolCallId` to `author`. */
export function answerAuthorEntry(author: MessageAuthor, toolCallId: string): AuthorEntryData {
	return { ...author, toolCallId };
}

export interface ChatAuthors {
	/** The authors of the user messages at one timestamp, in transcript order; `null` is a message nobody is named on. */
	readonly messages: ReadonlyMap<number, readonly (MessageAuthor | null)[]>;
	readonly answers: ReadonlyMap<string, MessageAuthor>;
}

/** Every author a chat's entries name, by user message and by answered tool call; a message's author entry comes before it. */
export function chatAuthors(entries: readonly SessionEntry[]): ChatAuthors {
	const messages = new Map<number, (MessageAuthor | null)[]>();
	const answers = new Map<string, MessageAuthor>();
	const add = (at: number, author: MessageAuthor | null) => {
		const known = messages.get(at);
		if (known) known.push(author);
		else messages.set(at, [author]);
	};
	let pending: { readonly at: number; readonly author: MessageAuthor } | null = null;
	const flush = () => {
		if (pending) add(pending.at, pending.author);
		pending = null;
	};
	for (const entry of entries) {
		if (entry.type === "message" && entry.message.role === "user") {
			if (pending?.at !== entry.message.timestamp) add(entry.message.timestamp, null);
			flush();
			continue;
		}
		if (entry.type !== "custom" || entry.customType !== AUTHOR_ENTRY) continue;
		const data = authorOf(entry.data);
		if (!data) continue;
		if (data.toolCallId !== undefined) answers.set(data.toolCallId, authorOnly(data));
		else if (data.messageAt !== undefined) {
			flush();
			pending = { at: data.messageAt, author: authorOnly(data) };
		}
	}
	flush();
	return { messages, answers };
}

const isGuest = (value: unknown): value is GuestDriver =>
	typeof value === "object" &&
	value !== null &&
	isText(Reflect.get(value, "personId")) &&
	typeof Reflect.get(value, "name") === "string";

/** The guest drivers a chat's entries last recorded. */
export function chatGuests(entries: readonly SessionEntry[]): GuestDriver[] {
	const last = entries.findLast(
		(entry) => entry.type === "custom" && entry.customType === GUESTS_ENTRY,
	);
	const guests = last?.type === "custom" ? last.data : undefined;
	return Array.isArray(guests) ? guests.filter(isGuest) : [];
}

/** The transcript with `author` on the user messages and `answeredBy` on the tool results its entries name. */
export function attributeMessages(
	messages: readonly TranscriptMessage[],
	authors: ChatAuthors,
): TranscriptMessage[] {
	if (authors.messages.size === 0 && authors.answers.size === 0) return [...messages];
	const seen = new Map<number, number>();
	return messages.map((message) => {
		if (message.role === "user") {
			const nth = seen.get(message.timestamp) ?? 0;
			seen.set(message.timestamp, nth + 1);
			const author = authors.messages.get(message.timestamp)?.[nth];
			return author ? { ...message, author } : message;
		}
		if (message.role === "toolResult") {
			const answeredBy = authors.answers.get(message.toolCallId);
			return answeredBy ? { ...message, answeredBy } : message;
		}
		return message;
	});
}
