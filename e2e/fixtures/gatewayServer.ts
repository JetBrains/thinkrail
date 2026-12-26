import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GatewaySpawnerSetting } from "@thinkrail/contracts";
import { createGateway, type GatewayOptions, gatewayLinkUrl } from "@thinkrail/server";
import { findFreePort } from "@thinkrail/shared/freePort";
import { toolHomeEnv } from "@thinkrail/shared/toolHomes";

type Spawner = GatewayOptions["spawner"];

const PRINCIPAL_HEADER = "x-thinkrail-gateway-principal";
const HOST_START_MS = 60_000;
const [root = "", staticDir = "", mode = "pages", port = "0", firstHostPort] =
	process.argv.slice(2);
if (!root || !staticDir) {
	throw new Error(
		"usage: gatewayServer.ts <state dir> <web dist> [pages|hosts] [port] [first host port]",
	);
}

function signedPerson(header: string | null): string {
	const encoded = header?.split(".")[1] ?? "";
	return Buffer.from(encoded, "base64url").toString("utf8");
}

const pageHostSockets = { next: 0 };

/** Stand-in hosts of one backend kind: a page naming its person and who the gateway signed for. */
function pageHosts(kind: "os-user" | "container" = "os-user"): Spawner {
	const hosts = new Map<string, { stop: () => void; path: string }>();
	return {
		kind,
		async ensure(spec) {
			const running = hosts.get(spec.personId);
			if (running) return { socketPath: running.path };
			const { name } = JSON.parse(readFileSync(spec.gatewaySecretFile, "utf8")) as { name: string };
			const path = join(root, `host-${pageHostSockets.next++}.sock`);
			const server = Bun.serve({
				unix: path,
				fetch(req) {
					const as = signedPerson(req.headers.get(PRINCIPAL_HEADER));
					return new Response(
						`<!doctype html><title>host</title><p data-testid="e2e-person-host">${name}'s host, opened by ${as === spec.personId ? "its owner" : "someone else"}</p>`,
						{ headers: { "content-type": "text/html" } },
					);
				},
			});
			hosts.set(spec.personId, { stop: () => server.stop(true), path });
			return { socketPath: path };
		},
		async stop(personId) {
			hosts.get(personId)?.stop();
			hosts.delete(personId);
		},
		async status(personId) {
			return hosts.has(personId) ? "running" : "stopped";
		},
	};
}

/** Each person's real ThinkRail host, a child process on its socket with a data and agent dir of its own under `<root>/people/<user>/`. */
const children = new Set<ChildProcess>();
process.on("exit", () => {
	for (const child of children) child.kill("SIGTERM");
});

function realHosts(): Spawner {
	const hosts = new Map<string, { child: ChildProcess; socketPath: string }>();
	return {
		kind: "e2e-hosts",
		async ensure(spec) {
			const running = hosts.get(spec.personId);
			if (running?.child.exitCode === null) return { socketPath: running.socketPath };
			const home = dirname(spec.dataDir);
			mkdirSync(home, { recursive: true });
			const socketPath = join(root, `h${process.pid}-${children.size}.sock`);
			const child = spawn(
				process.execPath,
				[join(import.meta.dir, "gatewayHost.ts"), socketPath, spec.gatewaySecretFile, staticDir],
				{
					stdio: ["ignore", "ignore", "inherit"],
					env: {
						...process.env,
						...toolHomeEnv(home),
						...spec.env,
						THINKRAIL_DATA_DIR: spec.dataDir,
						PI_CODING_AGENT_DIR: join(home, "agent"),
						PI_OFFLINE: "1",
						THINKRAIL_GH_OFFLINE: "1",
					},
				},
			);
			children.add(child);
			hosts.set(spec.personId, { child, socketPath });
			const deadline = Date.now() + HOST_START_MS;
			while (!existsSync(socketPath)) {
				if (child.exitCode !== null || Date.now() > deadline) {
					throw new Error(`the host for ${spec.personId} did not open its socket`);
				}
				await Bun.sleep(50);
			}
			return { socketPath };
		},
		async stop(personId) {
			hosts.get(personId)?.child.kill("SIGTERM");
			hosts.delete(personId);
		},
		async status(personId) {
			return hosts.get(personId)?.child.exitCode === null ? "running" : "stopped";
		},
	};
}

const people = join(root, "people");
const pages = { "os-user": pageHosts("os-user"), container: pageHosts("container") };
const first = firstHostPort
	? Number(firstHostPort)
	: await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
const gateway = await createGateway({
	port: Number(port),
	hostname: "127.0.0.1",
	llmPort: 0,
	hostPorts: { first, last: first + 3 },
	dir: join(root, "gateway"),
	staticDir,
	spawner: mode === "hosts" ? realHosts() : pages["os-user"],
	personDataDir: (osUser) => join(people, osUser, "data"),
	...(mode === "hosts"
		? {}
		: {
				spawnerChoice: {
					setting: { kind: "os-user" as const },
					build: (setting: GatewaySpawnerSetting) => ({
						spawner: pages[setting.kind],
						personSocket: (osUser: string) => join(people, osUser, "host.sock"),
						personDataDir: (osUser: string) => join(people, osUser, "data"),
					}),
				},
			}),
});
const origin = `http://127.0.0.1:${gateway.port}`;
const claim = gateway.claimToken;
console.log(
	JSON.stringify({
		origin,
		firstHostPort: first,
		claimUrl: claim
			? gatewayLinkUrl(origin, {
					kind: "claim",
					token: claim.token,
					linkFingerprint: gateway.linkFingerprint,
				})
			: null,
	}),
);
function stopChild(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise((resolve) => {
		const forced = setTimeout(() => child.kill("SIGKILL"), 5_000);
		child.once("exit", () => {
			clearTimeout(forced);
			resolve();
		});
		child.kill("SIGTERM");
	});
}

process.on("SIGTERM", () => {
	gateway.stop();
	void Promise.all([...children].map(stopChild)).then(() => process.exit(0));
});
