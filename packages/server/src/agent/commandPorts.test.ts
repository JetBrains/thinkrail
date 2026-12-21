import { afterEach, expect, test } from "bun:test";
import { createServer, type Server } from "node:net";
import type { BackgroundCommandSnapshot, BackgroundCommands } from "pi-background-commands";
import { createCommandPorts, probeLocalPort } from "./commandPorts";

function fakeCommands() {
	const snapshots = new Map<string, BackgroundCommandSnapshot>();
	const listeners = new Set<() => void>();
	const commands: BackgroundCommands = {
		sessionId: "s",
		start: () => {
			throw new Error("unused");
		},
		list: () => [...snapshots.values()],
		find: () => undefined,
		onChange: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		bindCompletion: () => () => {},
		flushCompletions: () => {},
		dispose: async () => {},
	};
	const report = (id: string, patch: Partial<BackgroundCommandSnapshot>, drop?: "addresses") => {
		const next: BackgroundCommandSnapshot = {
			id,
			sessionId: "s",
			name: id,
			command: id,
			status: "running",
			startedAt: 1,
			...snapshots.get(id),
			...patch,
		};
		if (drop) {
			const { addresses: _addresses, ...rest } = next;
			snapshots.set(id, rest);
		} else snapshots.set(id, next);
		for (const listener of [...listeners]) listener();
	};
	return { commands, report, listeners };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a printed address is probed at once and on every sweep, publishing only when the answer changes", async () => {
	const answers = new Map<number, boolean>([[5173, true]]);
	const probed: number[] = [];
	const ports = createCommandPorts({
		probe: async (port) => {
			probed.push(port);
			return answers.get(port) ?? false;
		},
		intervalMs: 10,
	});
	const { commands, report } = fakeCommands();
	let published = 0;
	const tracked = ports.track("w", "s", commands, () => {
		published++;
	});
	try {
		report("dev", {});
		expect(ports.portsFor("w", "s", "dev")).toBeUndefined();
		report("dev", { addresses: ["http://localhost:5173/", "http://127.0.0.1:6006/"] });
		expect(ports.portsFor("w", "s", "dev")).toEqual([
			{ port: 5173, url: "http://localhost:5173/", listening: true },
			{ port: 6006, url: "http://127.0.0.1:6006/", listening: true },
		]);
		await settle();
		expect(probed.slice(0, 2)).toEqual([5173, 6006]);
		expect(ports.portsFor("w", "s", "dev")?.map((port) => port.listening)).toEqual([true, false]);
		expect(published).toBe(1);
		answers.set(5173, false);
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(ports.portsFor("w", "s", "dev")?.[0]?.listening).toBe(false);
		expect(published).toBe(2);
		report("dev", { status: "completed", finishedAt: 2 }, "addresses");
		expect(ports.portsFor("w", "s", "dev")).toBeUndefined();
		const before = probed.length;
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(probed.length).toBe(before);
	} finally {
		tracked.finish();
	}
});

test("scheme-default ports are probed as 80 and 443, never as port zero", async () => {
	const probed: number[] = [];
	const ports = createCommandPorts({
		probe: async (port) => {
			probed.push(port);
			return true;
		},
		intervalMs: 1000,
	});
	const { commands, report } = fakeCommands();
	const tracked = ports.track("w", "s", commands, () => {});
	try {
		report("dev", { addresses: ["http://localhost:80/", "https://localhost:443/"] });
		expect(ports.portsFor("w", "s", "dev")).toEqual([
			{ port: 80, url: "http://localhost:80/", listening: true },
			{ port: 443, url: "https://localhost:443/", listening: true },
		]);
		await settle();
		expect(probed).toEqual([80, 443]);
	} finally {
		tracked.finish();
	}
});

test("finishing a session forgets its ports, stops listening and never publishes again", async () => {
	let publish = 0;
	const ports = createCommandPorts({ probe: async () => false, intervalMs: 10 });
	const { commands, report, listeners } = fakeCommands();
	const tracked = ports.track("w", "s", commands, () => {
		publish++;
	});
	report("dev", { addresses: ["http://localhost:3000/"] });
	tracked.finish();
	await new Promise((resolve) => setTimeout(resolve, 30));
	expect(listeners.size).toBe(0);
	expect(ports.portsFor("w", "s", "dev")).toBeUndefined();
	expect(publish).toBe(0);
});

let server: Server | undefined;
afterEach(() => {
	server?.close();
	server = undefined;
});

test("the local probe answers for a listening socket and not for a closed one", async () => {
	server = createServer((socket) => socket.end());
	const port = await new Promise<number>((resolve) =>
		server?.listen(0, "127.0.0.1", () => {
			const address = server?.address();
			resolve(typeof address === "object" && address ? address.port : 0);
		}),
	);
	expect(await probeLocalPort(port)).toBe(true);
	await new Promise((resolve) => server?.close(resolve));
	server = undefined;
	expect(await probeLocalPort(port)).toBe(false);
});
