import { expect, test } from "bun:test";
import { SCHEDULED_SEND_PROTOCOL_VERSION, type ScheduledSend } from "@thinkrail/contracts";
import { useAppStore } from "./appStore";
import { selectScheduledSendSupported, selectScheduledSends } from "./selectors";

const send = (id: string): ScheduledSend => ({
	id,
	sessionId: "s1",
	text: id,
	sendAt: 1,
	createdAt: 0,
});

test("a chat's scheduled sends are replaced whole, and an empty list forgets the chat", () => {
	const store = useAppStore.getState();
	store.applyScheduledSends("s1", [send("a"), send("b")]);
	store.applyScheduledSends("s2", [send("c")]);
	expect(selectScheduledSends(useAppStore.getState(), "s1").map((s) => s.id)).toEqual(["a", "b"]);
	store.applyScheduledSends("s1", []);
	expect("s1" in useAppStore.getState().scheduledSends).toBe(false);
	expect(selectScheduledSends(useAppStore.getState(), "s1")).toBe(
		selectScheduledSends(useAppStore.getState(), "missing"),
	);
	expect(selectScheduledSends(useAppStore.getState(), "s2")).toHaveLength(1);
});

test("send later needs a host on the scheduled-send protocol", () => {
	expect(selectScheduledSendSupported({ protocolVersion: null })).toBe(false);
	expect(
		selectScheduledSendSupported({ protocolVersion: SCHEDULED_SEND_PROTOCOL_VERSION - 1 }),
	).toBe(false);
	expect(selectScheduledSendSupported({ protocolVersion: SCHEDULED_SEND_PROTOCOL_VERSION })).toBe(
		true,
	);
});

test("a welcome from a host without scheduled sends clears the cached rows", () => {
	const store = useAppStore.getState();
	store.applyScheduledSends("s1", [send("a")]);
	store.installWelcomeSnapshot(SCHEDULED_SEND_PROTOCOL_VERSION, [], []);
	expect(selectScheduledSends(useAppStore.getState(), "s1")).toHaveLength(1);
	store.installWelcomeSnapshot(SCHEDULED_SEND_PROTOCOL_VERSION - 1, [], []);
	expect(selectScheduledSends(useAppStore.getState(), "s1")).toHaveLength(0);
});
