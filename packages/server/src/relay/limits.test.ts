import { expect, test } from "bun:test";
import { DEFAULT_RELAY_LIMITS, HandshakeGate, HostMeters } from "./limits";

test("a host holds at most its streams at once and spends at most its bytes per minute", () => {
	let clock = 0;
	const meters = new HostMeters(
		{ ...DEFAULT_RELAY_LIMITS, streamsPerHost: 2, bytesPerMinutePerHost: 100 },
		() => clock,
	);
	const first = meters.open("a");
	const second = meters.open("a");
	expect(first && second).toBeTruthy();
	expect(meters.open("a")).toBeNull();
	expect(meters.open("b")).not.toBeNull();
	first?.close();
	first?.close();
	expect(meters.streams("a")).toBe(1);
	expect(second?.count(60)).toBe(true);
	expect(second?.count(60)).toBe(false);
	second?.close();
	expect(meters.open("a")).toBeNull();
	clock += 60_000;
	expect(meters.open("a")?.count(100)).toBe(true);
});

test("an address starts so many handshakes a minute and leaves so many unfinished", () => {
	let clock = 0;
	const gate = new HandshakeGate(
		{ ...DEFAULT_RELAY_LIMITS, handshakesPerMinute: 3, pendingHandshakes: 2 },
		() => clock,
	);
	const first = gate.enter("1.2.3.4");
	const second = gate.enter("1.2.3.4");
	expect(gate.enter("1.2.3.4")).toBeNull();
	expect(gate.enter("5.6.7.8")).not.toBeNull();
	first?.();
	second?.();
	expect(gate.enter("1.2.3.4")).not.toBeNull();
	expect(gate.enter("1.2.3.4")).toBeNull();
	clock += 60_000;
	expect(gate.enter("1.2.3.4")).not.toBeNull();
});
