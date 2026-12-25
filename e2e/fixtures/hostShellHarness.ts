/** The desktop's real host registry beside the lane host, for host-shell.spec.ts (e2e SPEC § Desktop host shell). */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acceptChannel, type ChannelTransport, createChannelKeys } from "@thinkrail/channel";
import { serveEntryPoint } from "@thinkrail/channel/link";
import {
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	type AccessWhoami,
	base64UrlToBytes,
	bytesToBase64Url,
	CHANNEL_VERSION_MISMATCH,
	CLAIM_PATH,
	encodeChannelAdmission,
	hostFingerprintOfDigest,
	hostIdOfDigest,
	OWNER_TOKEN_PARAM,
	PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { version } from "@thinkrail/shared/version";
import { HostManager } from "../../apps/desktop/src/hosts";
import { frameableEntry } from "./frameableEntry";

const rootDir = resolve(import.meta.dir, "../..");
const [laneOrigin = "", ownerToken = "", staticDir = "", secondRepo = "", mode = ""] =
	process.argv.slice(2);
const alone = mode === "alone";
const dir = mkdtempSync(join(tmpdir(), "tr-host-shell-"));

function freePort(): number {
	const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = probe.port ?? 0;
	probe.stop(true);
	return port;
}

const home = join(dir, "second");
mkdirSync(home, { recursive: true });
const secondPort = freePort();
let second: ReturnType<typeof Bun.spawn> | undefined;

/** A second ThinkRail host, as `thinkrail serve` on this machine; answers its output once it names `ready`. */
async function startSecondHost(ready: RegExp): Promise<string> {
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
			String(secondPort),
			"--no-analytics",
		],
		{ env, stdout: "pipe", stderr: "ignore" },
	);
	second = child;
	const decoder = new TextDecoder();
	let text = "";
	for await (const chunk of child.stdout) {
		text += decoder.decode(chunk, { stream: true });
		const match = ready.exec(text);
		if (match?.[1]) return match[1];
	}
	throw new Error(`the second host did not start:\n${text}`);
}

/** Opens the fixture repository on the second host, as its owner. */
async function openSecondProject(): Promise<void> {
	const token = readFileSync(join(home, "data/access/owner-token"), "utf8").trim();
	const socket = new WebSocket(
		`ws://127.0.0.1:${secondPort}/ws?${OWNER_TOKEN_PARAM}=${encodeURIComponent(token)}`,
	);
	await new Promise<void>((resolve, reject) => {
		socket.onopen = () =>
			socket.send(
				JSON.stringify({ id: "open", method: "project.open", params: { path: secondRepo } }),
			);
		socket.onmessage = ({ data }) => {
			const answer = JSON.parse(String(data)) as { id?: string; ok?: boolean };
			if (answer.id !== "open") return;
			if (answer.ok) resolve();
			else reject(new Error(`project.open failed on the second host: ${data}`));
		};
		socket.onclose = () => reject(new Error("the second host closed the socket"));
	}).finally(() => socket.close());
}

/** A host that pairs and admits any device but names an older release, so a real link stops with `version_mismatch`; its claim link. */
async function startStaleHost(): Promise<string> {
	const pair = generateKeyPairSync("ed25519");
	const signingPublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
	const signingKey = base64UrlToBytes(signingPublicKey) ?? new Uint8Array();
	const digest = createHash("sha256").update(signingKey).digest();
	const keys = await createChannelKeys({
		signingPublicKey: signingKey,
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
	const answers: Record<string, unknown> = {
		"/access/whoami": {
			hostId: hostIdOfDigest(digest),
			fingerprint: hostFingerprintOfDigest(digest),
			hostName: "Old server",
			hostPublicKey: signingPublicKey,
			channelPublicKey: bytesToBase64Url(keys.staticPublicKey),
			channelBinding: bytesToBase64Url(keys.binding),
		},
		"/access/challenge": { challenge: bytesToBase64Url(new Uint8Array(32)) },
		"/access/claim": {},
	};
	interface Socket {
		onMessage?: (bytes: Uint8Array) => void;
		onClose?: (code: number) => void;
	}
	const server = Bun.serve<Socket>({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req, srv) {
			const { pathname } = new URL(req.url);
			if (pathname === "/channel" && srv.upgrade(req, { data: {} })) return;
			const answer = answers[pathname];
			return answer ? Response.json(answer) : new Response("not found", { status: 404 });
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
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: "token",
		[ACCESS_LINK_FINGERPRINT_KEY]: digest.toString("base64url"),
	});
	return `http://127.0.0.1:${server.port}${CLAIM_PATH}#${fragment}`;
}

const laneHost = (await (await fetch(`${laneOrigin}/access/whoami`)).json()) as AccessWhoami;
const routes = new Map<string, string>();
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
	routeFor: (hostId) => routes.get(hostId) ?? "#/v1",
	serveEntry: (link) => frameableEntry(serveEntryPoint(link)),
});
await hosts.start();
const claimLink = await startSecondHost(/^claim → (\S+)$/m);
await openSecondProject();
const add = async (link: string) => {
	const added = await hosts.addByLink({ link, personName: "Dana", deviceName: "E2E desktop" });
	if (!added.ok) throw new Error(`pairing failed: ${JSON.stringify(added)}`);
	return added;
};
const staleHostId = alone ? "none" : (await add(await startStaleHost())).hostId;
const secondHostId = alone ? "none" : (await add(claimLink)).hostId;
hosts.select("local");

type Call = { method: string; arg?: unknown };
const api = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(req) {
		const { method, arg } = (await req.json()) as Call;
		const id = typeof arg === "string" ? arg : "";
		switch (method) {
			case "getState":
				return Response.json(hosts.state());
			case "select":
				hosts.select(id);
				return Response.json(null);
			case "update":
				void hosts.update(id);
				return Response.json(null);
			case "remove":
				hosts.remove(id);
				return Response.json(null);
			case "routeChanged": {
				const { origin, route } = arg as { origin: string; route: string };
				const hostId = hosts.hostForOrigin(origin);
				if (hostId) routes.set(hostId, route);
				return Response.json(null);
			}
			case "stopSecond":
				second?.kill();
				await second?.exited;
				return Response.json(null);
			case "startSecond":
				await startSecondHost(/^thinkrail serve → (\S+)$/m);
				return Response.json(null);
			case "addByLink":
				return Response.json(alone ? await add(claimLink) : { ok: false, error: "failed" });
			case "sshHosts":
				return Response.json(["old-box"]);
			case "addBySsh":
				return Response.json(
					(arg as { update?: boolean }).update
						? { ok: true, hostId: secondHostId, keepRunning: "sudo loginctl enable-linger dana" }
						: { ok: false, error: "update-needed", detail: "0.4.0 → 0.5.0" },
				);
			default:
				return Response.json({ ok: false, error: "failed" });
		}
	},
});

const stop = () => {
	hosts.stop();
	second?.kill();
	rmSync(dir, { recursive: true, force: true });
	process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
console.log(`ready ${api.port} ${secondHostId} ${staleHostId}`);
