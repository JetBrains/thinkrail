import { afterAll, beforeEach, expect, test } from "bun:test";
import { useAppStore } from "../store";
import { RequestError } from "../transport";
import { showRefusedSend } from "./refusedSend";

const initial = useAppStore.getInitialState();
const image = {
	name: "plan.png",
	content: { type: "image" as const, data: "a", mimeType: "image/png" },
};
const chat = () => useAppStore.getState().sessions.s1;

beforeEach(() => {
	useAppStore.setState(initial, true);
	useAppStore.getState().openChatSession("w1", "s1", null, "medium");
});
afterAll(() => useAppStore.setState(initial, true));

test("a message that may have run goes back to its chat's composer with the warning", () => {
	const sent = useAppStore.getState().appendUserMessage("s1", "deploy", [image]);
	const refusal = new RequestError("SEND_ALREADY_RECEIVED", "check the chat");
	showRefusedSend("s1", refusal, sent, "deploy", [image]);
	expect(chat()).toMatchObject({ draft: "deploy", sendUnconfirmed: {} });
	expect(chat()?.promptImages.images).toMatchObject([image]);
});

test("any other refusal is shown under the message", () => {
	const sent = useAppStore.getState().appendUserMessage("s1", "deploy");
	showRefusedSend("s1", new Error("No API key"), sent, "deploy");
	expect(chat()).toMatchObject({ draft: "", sendUnconfirmed: null });
	expect(chat()?.turns).toMatchObject([{ id: sent }, { kind: "error", text: "No API key" }]);
	expect(chat()?.turns[0]).not.toHaveProperty("optimistic");
});
