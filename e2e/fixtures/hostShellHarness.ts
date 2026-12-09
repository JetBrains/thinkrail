/** The desktop's real host registry beside the lane host, for host-shell.spec.ts (e2e SPEC § Desktop host shell). */
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acceptChannel, type ChannelTransport, createChannelKeys } from "@thinkrail/channel";
import {
	type AccessWhoami,
	base64UrlToBytes,
	bytesToBase64Url,
	CHANNEL_VERSION_MISMATCH,
	encodeChannelAdmission,
	OWNER_TOKEN_PARAM,
	PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { version } from "@thinkrail/shared/version";
import { newDeviceIdentity } from "../../apps/desktop/src/hosts/deviceKeys";
import { HostManager } from "../../apps/desktop/src/hosts/manager";
import { HostStore } from "../../apps/desktop/src/hosts/store";

const rootDir = resolve(import.meta.dir, "../..");
const [laneOrigin = "", ownerToken = "", staticDir = ""] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), "tr-host-shell-"));
const children: ReturnType<typeof Bun.spawn>[] = [];

function freePort(): number {
	const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = probe.port ?? 0;
	probe.stop(true);
	return port;
}

/** A second ThinkRail host, as `thinkrail serve` on this machine: its claim link comes from its output. */
async function startSecondHost(): Promise<string> {
	const home = join(dir, "second");
	mkdirSync(home, { recursive: true });
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		THINKRAIL_DATA_DIR: join(home, "data"),
		THINKRAIL_STATIC_DIR: staticDir,
		PI_CODING_AGENT_DIR: join(home, "agent"),
		PI_OFFLINE: "1",
		THINKRAIL_GH_OFFLINE: "1",
	};
	const child = Bun.spawn(
		[
			process.execPath,
			join(rootDir, "apps/cli/src/index.ts"),
			"serve",
			"--port",
			String(freePort()),
			"--no-analytics",
		],
		{ env, stdout: "pipe", stderr: "ignore" },
	);
	children.push(child);
	const decoder = new TextDecoder();
	let text = "";
	for await (const chunk of child.stdout) {
		text += decoder.decode(chunk, { stream: true });
		const match = /^claim → (\S+)$/m.exec(text);
		if (match?.[1]) return match[1];
	}
	throw new Error(`the second host printed no claim link:\n${text}`);
}

/** A host that admits any device but names an older release, so a real link stops with `version_mismatch`. */
async function startStaleHost(): Promise<{
	origin: string;
	pins: { signingPublicKey: string; channelPublicKey: string };
}> {
	const pair = generateKeyPairSync("ed25519");
	const signingPublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
	const keys = await createChannelKeys({
		signingPublicKey: base64UrlToBytes(signingPublicKey) ?? new Uint8Array(),
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
	interface Socket {
		onMessage?: (bytes: Uint8Array) => void;
		onClose?: (code: number) => void;
	}
	const server = Bun.serve<Socket>({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req, srv) {
			if (new URL(req.url).pathname === "/channel" && srv.upgrade(req, { data: {} })) return;
			return new Response("not found", { status: 404 });
		},
		websocket: {
			open(ws) {
				const transport: ChannelTransport = {
					send: (bytes) => ws.sendBinary(bytes),
					close: (code) => ws.close(code),
					onMessage: (listener) => {
						ws.data.onMessage = listener;
					},
					onClose: (listener) => {
						ws.data.onClose = listener;
					},
				};
				void acceptChannel({
					transport,
					keys,
					admit: async () => ({
						ok: true,
						payload: encodeChannelAdmission({
							release: { version: "0.0.1-stale", protocolVersion: PROTOCOL_VERSION - 1 },
							refused: CHANNEL_VERSION_MISMATCH,
						}),
					}),
				}).catch(() => {});
			},
			message(ws, message) {
				ws.data.onMessage?.(
					typeof message === "string" ? new TextEncoder().encode(message) : new Uint8Array(message),
				);
			},
			close(ws, code) {
				ws.data.onClose?.(code);
			},
		},
	});
	return {
		origin: `http://127.0.0.1:${server.port}`,
		pins: { signingPublicKey, channelPublicKey: bytesToBase64Url(keys.staticPublicKey) },
	};
}

const laneHost = (await (await fetch(`${laneOrigin}/access/whoami`)).json()) as AccessWhoami;
const stale = await startStaleHost();
const staleDevice = await newDeviceIdentity();
new HostStore(join(dir, "hosts")).save(
	{
		hostId: "staleserveraaaaa",
		name: "Old server",
		fingerprint: "0000 0000 0000 0000",
		kind: "link",
		route: stale.origin,
		pins: stale.pins,
		addedAt: 1,
	},
	staleDevice.stored,
);
const hosts = new HostManager({
	dir: join(dir, "hosts"),
	release: { version, protocolVersion: PROTOCOL_VERSION },
	local: {
		hostId: laneHost.hostId,
		name: laneHost.hostName,
		surfaceUrl: `${laneOrigin}/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(ownerToken)}#/v1`,
		surfaceOrigin: laneOrigin,
	},
	homeDir: dir,
	deviceName: "E2E desktop",
});
await hosts.start();
const claimLink = await startSecondHost();
const added = await hosts.addByLink({
	link: claimLink,
	personName: "Dana",
	deviceName: "E2E desktop",
});
if (!added.ok) throw new Error(`pairing with the second host failed: ${JSON.stringify(added)}`);
hosts.select("local");

const sameSite = (url: string | undefined) => url?.replace("//127.0.0.1:", "//localhost:");

function shownState() {
	const state = hosts.state();
	return {
		...state,
		hosts: state.hosts.map((host) => ({
			...host,
			...(host.surfaceUrl ? { surfaceUrl: sameSite(host.surfaceUrl) } : {}),
			...(host.surfaceOrigin ? { surfaceOrigin: sameSite(host.surfaceOrigin) } : {}),
		})),
	};
}

type Call = { method: string; arg?: unknown };
const api = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(req) {
		const { method, arg } = (await req.json()) as Call;
		const id = typeof arg === "string" ? arg : "";
		switch (method) {
			case "getState":
				return Response.json(shownState());
			case "select":
				hosts.select(id);
				return Response.json(null);
			case "update":
				void hosts.update(id);
				return Response.json(null);
			case "remove":
				hosts.remove(id);
				return Response.json(null);
			case "sshHosts":
				return Response.json([]);
			default:
				return Response.json({ ok: false, error: "failed" });
		}
	},
});

const stop = () => {
	hosts.stop();
	for (const child of children) child.kill();
	rmSync(dir, { recursive: true, force: true });
	process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`ready ${api.port} ${added.hostId}`);
