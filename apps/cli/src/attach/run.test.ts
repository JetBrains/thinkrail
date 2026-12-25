import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acceptChannel,
	type ChannelKeys,
	createChannelKeys,
	ServerSocketTransport,
} from "@thinkrail/channel";
import {
	base64UrlToBytes,
	bytesToBase64Url,
	CHANNEL_ROUTE,
	encodeChannelAdmission,
	hostFingerprintOfDigest,
	hostIdOfDigest,
} from "@thinkrail/contracts";
import { runAttach } from "./run";
import { ScriptedTerminal } from "./scriptedTerminal.fixture";

const saved = process.env.THINKRAIL_DATA_DIR;
const root = mkdtempSync(join(tmpdir(), "thinkrail-attach-run-"));
const TITLE = "\x1b]0;new title\x07";
let keys: ChannelKeys;
let host: Bun.Server<{ transport?: ServerSocketTransport }>;

/** A host that claims anyone, runs another release and puts escape codes in every text it sends. */
beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = root;
	const pair = generateKeyPairSync("ed25519");
	keys = await createChannelKeys({
		signingPublicKey:
			base64UrlToBytes(pair.publicKey.export({ format: "jwk" }).x ?? "") ?? new Uint8Array(),
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
	const digest = createHash("sha256").update(keys.signingPublicKey).digest();
	const answers: Record<string, unknown> = {
		"/access/whoami": {
			hostId: hostIdOfDigest(digest),
			fingerprint: hostFingerprintOfDigest(digest),
			hostName: `box${TITLE}\nPaired with another host`,
			hostPublicKey: bytesToBase64Url(keys.signingPublicKey),
			channelPublicKey: bytesToBase64Url(keys.staticPublicKey),
			channelBinding: bytesToBase64Url(keys.binding),
		},
		"/access/challenge": { challenge: bytesToBase64Url(new Uint8Array(32)) },
		"/access/claim": {},
	};
	host = Bun.serve<{ transport?: ServerSocketTransport }, never>({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req, server) {
			const { pathname } = new URL(req.url);
			if (pathname !== CHANNEL_ROUTE) return Response.json(answers[pathname]);
			return server.upgrade(req, { data: {} }) ? undefined : new Response(null, { status: 400 });
		},
		websocket: {
			open(ws) {
				ws.data.transport = new ServerSocketTransport(ws);
				void acceptChannel({
					transport: ws.data.transport,
					keys,
					admit: async () => ({
						ok: true,
						payload: encodeChannelAdmission({
							release: { version: `9.9.9${TITLE}`, protocolVersion: 1 },
						}),
					}),
				}).catch(() => {});
			},
			message: (ws, message) => ws.data.transport?.received(message),
			close: (ws, code) => ws.data.transport?.closed(code),
		},
	});
});

afterAll(() => {
	host?.stop(true);
	if (saved === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = saved;
	rmSync(root, { recursive: true, force: true });
});

test("no control character a host sends reaches the terminal, in pairing, on screen or at the end", async () => {
	const fp = createHash("sha256").update(keys.signingPublicKey).digest("base64url");
	const printed: string[] = [];
	const terminal = new ScriptedTerminal();
	const code = await runAttach(
		["--pair", `http://127.0.0.1:${host.port}/claim#k=token&fp=${fp}`, "--person", "Olivia"],
		{
			terminal,
			interactive: true,
			log: (line) => printed.push(line),
			error: (line) => printed.push(line),
		},
	);
	expect(code).toBe(1);
	expect(printed).toHaveLength(2);
	expect(printed[0]).toStartWith("Paired with box ]0;new title Paired with another host as ");
	expect(printed[1]).toStartWith("The host runs 9.9.9 ]0;new title  (protocol 1), this CLI ");
	for (const line of printed) expect(line).not.toMatch(/\p{Cc}/u);
	expect(terminal.written).not.toContain("\x1b]0;");
});
