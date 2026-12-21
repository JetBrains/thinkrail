import { connect } from "node:net";
import type { CommandPort } from "@thinkrail/contracts";
import { addressPort, type BackgroundCommands } from "pi-background-commands";

export type PortProbe = (port: number) => Promise<boolean>;

const PROBE_INTERVAL_MS = 5000;
const PROBE_TIMEOUT_MS = 400;

function answers(host: string, port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect({ host, port });
		const done = (open: boolean) => {
			clearTimeout(timer);
			socket.destroy();
			resolve(open);
		};
		const timer = setTimeout(() => done(false), PROBE_TIMEOUT_MS);
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});
}

export const probeLocalPort: PortProbe = async (port) =>
	(await answers("127.0.0.1", port)) || (await answers("::1", port));

interface Tracked {
	url: string;
	listening: boolean;
}

interface Scope {
	commands: Map<string, Map<number, Tracked>>;
	publish: () => void;
}

export function createCommandPorts({
	probe = probeLocalPort,
	intervalMs = PROBE_INTERVAL_MS,
}: {
	probe?: PortProbe;
	intervalMs?: number;
} = {}) {
	const scopes = new Map<string, Scope>();
	let timer: ReturnType<typeof setInterval> | undefined;
	let sweeping = false;
	const key = (workspaceId: string, sessionId: string) => `${workspaceId}\u0000${sessionId}`;

	const probeAll = async (targets: [Scope, number, Tracked][]) => {
		const changed = new Set<Scope>();
		await Promise.all(
			targets.map(async ([scope, port, tracked]) => {
				const listening = await probe(port).catch(() => false);
				if (tracked.listening === listening) return;
				tracked.listening = listening;
				changed.add(scope);
			}),
		);
		for (const scope of changed) if ([...scopes.values()].includes(scope)) scope.publish();
	};

	const sweep = async () => {
		if (sweeping) return;
		sweeping = true;
		try {
			await probeAll(
				[...scopes.values()].flatMap((scope) =>
					[...scope.commands.values()].flatMap((ports) =>
						[...ports].map(([port, tracked]): [Scope, number, Tracked] => [scope, port, tracked]),
					),
				),
			);
		} finally {
			sweeping = false;
		}
	};

	const schedule = () => {
		const watching = [...scopes.values()].some((scope) => scope.commands.size > 0);
		if (watching && !timer) {
			timer = setInterval(() => void sweep(), intervalMs);
			timer.unref?.();
		} else if (!watching && timer) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	const sync = (scope: Scope, commands: BackgroundCommands) => {
		const serving = new Map(
			commands
				.list()
				.filter((snapshot) => snapshot.status === "running" && snapshot.addresses?.length)
				.map((snapshot) => [snapshot.id, snapshot.addresses ?? []]),
		);
		for (const id of scope.commands.keys()) if (!serving.has(id)) scope.commands.delete(id);
		const fresh: [Scope, number, Tracked][] = [];
		for (const [id, addresses] of serving) {
			const ports = scope.commands.get(id) ?? new Map<number, Tracked>();
			scope.commands.set(id, ports);
			for (const url of addresses) {
				const port = addressPort(url);
				if (ports.has(port)) continue;
				const tracked = { url, listening: true };
				ports.set(port, tracked);
				fresh.push([scope, port, tracked]);
			}
		}
		schedule();
		if (fresh.length > 0) void probeAll(fresh);
	};

	return {
		track(
			workspaceId: string,
			sessionId: string,
			commands: BackgroundCommands,
			publish: () => void,
		): { finish: () => void } {
			const id = key(workspaceId, sessionId);
			const scope: Scope = { commands: new Map(), publish };
			scopes.set(id, scope);
			const unsubscribe = commands.onChange(() => sync(scope, commands));
			sync(scope, commands);
			return {
				finish: () => {
					unsubscribe();
					if (scopes.get(id) === scope) scopes.delete(id);
					schedule();
				},
			};
		},
		portsFor(workspaceId: string, sessionId: string, commandId: string): CommandPort[] | undefined {
			const ports = scopes.get(key(workspaceId, sessionId))?.commands.get(commandId);
			if (!ports?.size) return undefined;
			return [...ports].map(([port, { url, listening }]) => ({ port, url, listening }));
		},
	};
}

const commandPorts = createCommandPorts();

export const trackCommandPorts = commandPorts.track;
export const commandPortsFor = commandPorts.portsFor;
