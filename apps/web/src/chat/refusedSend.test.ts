import { afterAll, beforeEach, expect, test } from "bun:test";
import { useAppStore } from "../store";
import { RequestError, RequestTimeoutError } from "../transport";
import { failedBeforeSend, settleRefusedSend } from "./refusedSend";

const initial = useAppStore.getInitialState();
const image = {
	name: "plan.png",
	content: { type: "image" as const, data: "a", mimeType: "image/png" },
};
const chat = () => useAppStore.getState().sessions.s1;
const send = () => useAppStore.getState().appendUserMessage("s1", "deploy", [image]);
const message = (sentTurnId?: string) => ({
	text: "deploy",
	attachments: [image],
	sentAt: 1,
	sentTurnId,
});
const unanswered = new RequestTimeoutError("timed out");
const unsent = new RequestTimeoutError("timed out", false);
const comesBack = (text: string, sentAt: number, error: Error = unsent) =>
	settleRefusedSend("s1", error, {
		text,
		attachments: [{ ...image, name: `${text}.png` }],
		sentAt,
	});
const reconnect = () => {
	useAppStore.getState().setStatus("disconnected");
	useAppStore.getState().setStatus("connected");
};

beforeEach(() => {
	useAppStore.setState(initial, true);
	useAppStore.getState().setStatus("connected");
	useAppStore.getState().openChatSession("w1", "s1", null, "medium");
});
afterAll(() => useAppStore.setState(initial, true));

test.each([
	["unconfirmed", new RequestError("SEND_ALREADY_RECEIVED", "check the chat")],
	["unanswered", new RequestTimeoutError("timed out")],
	["unanswered", new RequestError("REQUEST_REPLY_NOT_KEPT", "already executed")],
	["unanswered", new RequestError("ACCESS_DENIED", "no access", undefined, true)],
	["unreachable", new RequestTimeoutError("timed out", false)],
] as const)("a message that ends %s goes back whole to its chat's composer", (kind, error) => {
	expect(settleRefusedSend("s1", error, message(send()))).toBe(true);
	expect(chat()).toMatchObject({ draft: "deploy", sendNotice: { kind }, turns: [] });
	expect(chat()?.promptImages.images).toMatchObject([image]);
});

test("a refusal the chat keeps is shown under the message", () => {
	const sent = send();
	expect(settleRefusedSend("s1", new Error("No API key"), message(sent))).toBe(false);
	expect(chat()).toMatchObject({ draft: "", sendNotice: null });
	expect(chat()?.turns).toMatchObject([{ id: sent }, { kind: "error", text: "No API key" }]);
	expect(chat()?.turns[0]).not.toHaveProperty("optimistic");
});

test.each([
	["unreachable", new RequestError("REQUEST_REPLY_NOT_KEPT", "already executed")],
	["unreachable", new RequestTimeoutError("timed out")],
	["refused", new RequestError("ACCESS_DENIED", "no access", undefined, true)],
] as const)("a message whose stop failed first was not sent: %s", (kind, error) => {
	reconnect();
	settleRefusedSend("s1", failedBeforeSend(error), message("gone"));
	expect(chat()).toMatchObject({ draft: "deploy", sendNotice: { kind } });
});

test("a refusal by access of a message sent only once says that, not that it may have run", () => {
	settleRefusedSend("s1", new RequestError("ACCESS_DENIED", "no access"), message(send()));
	expect(chat()?.turns).toMatchObject([{}, { kind: "error", text: "no access" }]);
});

test("a refusal the transcript's next read would drop goes back with its reason", () => {
	const sent = send();
	reconnect();
	expect(settleRefusedSend("s1", new Error("Unknown session"), message(sent))).toBe(true);
	expect(chat()).toMatchObject({
		draft: "deploy",
		sendNotice: { kind: "refused", reason: "Unknown session" },
		turns: [],
	});
	expect(chat()?.promptImages.images).toMatchObject([image]);
});

test("a refusal after the read already dropped the message still gives it back", () => {
	expect(settleRefusedSend("s1", new Error("Unknown session"), message("gone"))).toBe(true);
	expect(chat()).toMatchObject({ draft: "deploy", sendNotice: { kind: "refused" } });
});

test("a message that may have run keeps that warning when its resend cannot leave", () => {
	const previous = { kind: "unconfirmed" } as const;
	settleRefusedSend("s1", unsent, { ...message(send()), previous });
	expect(chat()?.sendNotice).toEqual(previous);
	expect(chat()?.sendNotice).not.toBe(previous);
});

test("a refused message that was to be queued has no bubble, so it goes back beside its error", () => {
	expect(settleRefusedSend("s1", new Error("No API key"), message())).toBe(true);
	expect(chat()).toMatchObject({ draft: "deploy", turns: [{ kind: "error" }] });
});

test("messages that come back stand in the order they were sent, over what was typed since", () => {
	useAppStore.getState().setChatDraft("s1", "typed since");
	comesBack("deploy", 1, unanswered);
	comesBack("open the page", 3);
	comesBack("check status", 2);
	expect(chat()?.draft).toBe("deploy\n\ncheck status\n\nopen the page\n\ntyped since");
	expect(chat()?.promptImages.images.map(({ name }) => name)).toEqual([
		"deploy.png",
		"check status.png",
		"open the page.png",
	]);
});

test("a message that never left does not hide that one beside it may have run", () => {
	comesBack("deploy", 1, unanswered);
	comesBack("check status", 2);
	expect(chat()?.sendNotice).toEqual({ kind: "unanswered" });
	comesBack("open the page", 3, new RequestError("SEND_ALREADY_RECEIVED", "check the chat"));
	expect(chat()?.sendNotice).toEqual({ kind: "unconfirmed" });
});

test("a message that comes back while another uploads stays out of the text being sent", () => {
	const store = useAppStore.getState();
	comesBack("deploy", 1);
	store.updateChatPromptImages("s1", (images) => ({ ...images, upload: new AbortController() }));
	comesBack("check status", 2);
	comesBack("open the page", 3);
	expect(chat()?.draft).toBe("check status\n\nopen the page\n\ndeploy");
});
