import { expect, test } from "bun:test";
import { addressShare, DEFAULT_RELAY_LIMITS, HandshakeGate, HostMeters } from "./limits";

const LIMITS = {
	...DEFAULT_RELAY_LIMITS,
	streamsPerHost: 2,
	bytesPerMinutePerHost: 100,
	anonymousStreams: 3,
	anonymousBytesPerMinute: 80,
	streamsPerAddress: 2,
	bytesPerMinutePerAddress: 50,
};

test("a host's signed-in streams have their own room, which other traffic never uses up", () => {
	let clock = 0;
	const meters = new HostMeters(LIMITS, () => clock);
	const owner = meters.open("a", "1.1.1.1", true);
	const others = ["2.2.2.2", "3.3.3.3", "4.4.4.4"].map((from) => meters.open("a", from, false));
	expect(others.map((other) => other?.count(40))).toEqual([true, true, false]);
	others[0]?.close();
	expect(meters.open("a", "5.5.5.5", false)).toBeNull();
	expect(owner?.count(60)).toBe(true);
	const second = meters.open("a", "2.2.2.2", true);
	expect(second).not.toBeNull();
	expect(meters.open("a", "1.1.1.1", true)).toBeNull();
	second?.close();
	second?.close();
	expect(owner?.count(60)).toBe(false);
	expect(meters.open("a", "1.1.1.1", true)).toBeNull();
	clock += 60_000;
	expect(meters.open("a", "1.1.1.1", true)?.count(100)).toBe(true);
});

test("one address uses only its share of a host, and an IPv6 network counts as one address", () => {
	const meters = new HostMeters(LIMITS, () => 0);
	const first = meters.open("a", "2001:db8:1:2::1", false);
	expect(meters.open("a", "2001:db8:1:2:ffff::9", false)).not.toBeNull();
	expect(meters.open("a", "2001:db8:1:2::3", false)).toBeNull();
	expect(meters.open("a", "2001:db8:1:3::1", false)).not.toBeNull();
	expect(meters.open("b", "2001:db8:1:2::3", false)).not.toBeNull();
	expect(first?.count(51)).toBe(false);
	first?.close();
	expect(meters.open("a", "2001:db8:1:2::3", false)).toBeNull();
});

test("a stream the host answered as signed in leaves its address's share, while there is room", () => {
	const meters = new HostMeters(LIMITS, () => 0);
	const [first, second] = [1, 2].map(() => meters.open("a", "1.1.1.1", false));
	expect(meters.open("a", "1.1.1.1", false)).toBeNull();
	first?.signIn();
	expect(first?.count(90)).toBe(true);
	expect(meters.open("a", "1.1.1.1", false)).not.toBeNull();
	second?.signIn();
	expect(meters.open("a", "1.1.1.1", true)).toBeNull();
	first?.close();
	expect(meters.open("a", "1.1.1.1", true)).not.toBeNull();
});

test("addresses count by themselves in IPv4 and by their /64 in IPv6", () => {
	expect(addressShare("203.0.113.5")).toBe("203.0.113.5");
	expect(addressShare("::ffff:203.0.113.5")).toBe("203.0.113.5");
	expect(addressShare("2001:db8:0:7:1:2:3:4")).toBe("2001:db8:0:7::/64");
	expect(addressShare("2001:db8:0:7::4")).toBe("2001:db8:0:7::/64");
	expect(addressShare("2001:DB8::4")).toBe("2001:db8:0:0::/64");
	expect(addressShare("::1")).toBe("0:0:0:0::/64");
	expect(addressShare("unknown")).toBe("unknown");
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
	expect(gate.enter("2001:db8::1") && gate.enter("2001:db8::2")).not.toBeNull();
	expect(gate.enter("2001:db8::3")).toBeNull();
	first?.();
	second?.();
	expect(gate.enter("1.2.3.4")).not.toBeNull();
	expect(gate.enter("1.2.3.4")).toBeNull();
	clock += 60_000;
	expect(gate.enter("1.2.3.4")).not.toBeNull();
});
