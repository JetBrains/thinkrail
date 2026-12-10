import { describe, expect, test } from "bun:test";
import { LOCAL_OWNER } from "../access";
import { ClientRegistry, type HostClient } from "./clientRegistry";

const client = (clientKey: string): HostClient => ({
	data: { clientKey, protocolVersion: 1, principal: LOCAL_OWNER },
	readyState: 1,
	send: () => 1,
	getBufferedAmount: () => 0,
	close: () => {},
	terminate: () => {},
	subscribe: () => {},
	isSubscribed: () => true,
});

describe("ClientRegistry", () => {
	test("a newer connection under the same key replaces the older one and hands it back to close", () => {
		const registry = new ClientRegistry();
		const first = client("tab-1");
		const second = client("tab-1");
		expect(registry.attach(first)).toBeUndefined();
		expect(registry.attach(second)).toBe(first);
		expect(registry.get("tab-1")).toBe(second);
		expect(registry.attach(second)).toBeUndefined();
	});

	test("a displaced connection closing late does not drop its replacement", () => {
		const registry = new ClientRegistry();
		const first = client("tab-1");
		const second = client("tab-1");
		registry.attach(first);
		registry.attach(second);
		expect(registry.isCurrent(first)).toBe(false);
		expect(registry.detach(first)).toBe(false);
		expect(registry.has("tab-1")).toBe(true);
		expect(registry.detach(second)).toBe(true);
		expect(registry.has("tab-1")).toBe(false);
	});

	test("lists every live client once", () => {
		const registry = new ClientRegistry();
		const a = client("a");
		const b = client("b");
		registry.attach(a);
		registry.attach(b);
		expect([...registry.all()]).toEqual([a, b]);
		registry.clear();
		expect([...registry.all()]).toEqual([]);
	});
});
