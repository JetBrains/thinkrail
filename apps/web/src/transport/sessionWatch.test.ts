import { expect, test } from "bun:test";
import { createSessionWatch } from "./sessionWatch";

function recorder() {
	const sent: string[][] = [];
	const watch = createSessionWatch((sessionIds) => sent.push([...sessionIds]));
	return { sent, watch };
}

test("switching chats in one commit announces only the new set", async () => {
	const { sent, watch } = recorder();
	const release = watch("a");
	await Promise.resolve();
	release();
	watch("b");
	await Promise.resolve();
	expect(sent).toEqual([["a"], ["b"]]);
});

test("a session stays watched until its last view releases it, once each", async () => {
	const { sent, watch } = recorder();
	const first = watch("a");
	const second = watch("a");
	first();
	first();
	await Promise.resolve();
	second();
	await Promise.resolve();
	expect(sent).toEqual([["a"], []]);
});
