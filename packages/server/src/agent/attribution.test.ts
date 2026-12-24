import { expect, test } from "bun:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { TranscriptMessage } from "@thinkrail/contracts";
import {
	AUTHOR_ENTRY,
	answerAuthorEntry,
	attributeMessages,
	chatAuthors,
	messageAuthorEntry,
} from "./attribution";

const misha = { personId: "p_misha", name: "Misha", deviceId: "d_1", device: "Laptop" };
const olya = { personId: "p_olya", name: "Olya" };

const sent = (id: string, content: string, timestamp: number): SessionEntry =>
	({
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", content, timestamp },
	}) as SessionEntry;

const custom = (id: string, data: unknown): SessionEntry =>
	({
		type: "custom",
		id,
		parentId: null,
		timestamp: "2026-01-01T00:00:00.000Z",
		customType: AUTHOR_ENTRY,
		data,
	}) as SessionEntry;

test("the transcript names each user message's author by its timestamp and each answer's by its call", () => {
	const entries = [
		custom("a", messageAuthorEntry(misha, 100)),
		custom("b", answerAuthorEntry(olya, "call-1")),
		custom("c", { personId: 7, name: "broken" }),
		{ ...custom("d", messageAuthorEntry(olya, 300)), customType: "other" } as SessionEntry,
	];
	const messages: TranscriptMessage[] = [
		{ role: "user", content: "hi", timestamp: 100 },
		{ role: "user", content: "unattributed", timestamp: 200 },
		{ role: "user", content: "another extension's entry", timestamp: 300 },
		{
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "ask_user_question",
			content: [{ type: "text", text: "Keep it" }],
			isError: false,
			timestamp: 150,
		},
	];
	const attributed = attributeMessages(messages, chatAuthors(entries));
	expect(attributed[0]).toMatchObject({ author: misha });
	expect(attributed[1]).not.toHaveProperty("author");
	expect(attributed[2]).not.toHaveProperty("author");
	expect(attributed[3]).toMatchObject({ answeredBy: olya });
	expect(attributeMessages(messages, chatAuthors([]))).toEqual(messages);
});

test("messages sent in the same millisecond keep their own authors", () => {
	const entries = [
		custom("a", messageAuthorEntry(olya, 100)),
		sent("b", "from olya", 100),
		sent("c", "from the owner", 100),
		custom("d", messageAuthorEntry(misha, 100)),
		sent("e", "from misha", 100),
	];
	const messages: TranscriptMessage[] = ["from olya", "from the owner", "from misha"].map(
		(content) => ({ role: "user", content, timestamp: 100 }),
	);
	const attributed = attributeMessages(messages, chatAuthors(entries));
	expect(attributed.map((message) => ("author" in message ? message.author?.name : null))).toEqual([
		"Olya",
		null,
		"Misha",
	]);
});
