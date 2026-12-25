import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChannelKeys, type ChannelStream, createChannelKeys } from "@thinkrail/channel";
import { base64UrlToBytes, parseRelayUrl } from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { openRelayLink, type RelayLink, type RelayLinkOptions } from "./link";
import type { RelayAssignment } from "./protocol";
import { type RelayOptions, startRelay } from "./relay";

/** The channel keys of a new stand-in host. */
export async function testHostKeys(): Promise<ChannelKeys> {
	const pair = generateKeyPairSync("ed25519");
	const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
	return createChannelKeys({
		signingPublicKey: base64UrlToBytes(publicKey) ?? new Uint8Array(),
		sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
	});
}

/** The assignment of `link` once it opens; rejects when it stops instead. */
export function openedLink(link: RelayLink): Promise<RelayAssignment> {
	return new Promise((resolve, reject) => {
		const check = (state: RelayLink["state"]): void => {
			if (state.kind === "open") resolve(state.assignment);
			else if (state.kind === "stopped") reject(new Error(`the link stopped: ${state.reason}`));
		};
		check(link.state);
		link.onState(check);
	});
}

/** A relay without TLS on loopback, and stand-in hosts linked to it that answer streams as a test says. */
export async function testRelay(
	options: Partial<Pick<RelayOptions, "dir" | "hostPorts" | "limits" | "now" | "listen">> = {},
) {
	const dir = options.dir ?? mkdtempSync(join(tmpdir(), "trpi-relay-"));
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	const relay = await startRelay({
		dir,
		publicHost: "127.0.0.1",
		port: 0,
		hostPorts: { first, last: first + 3 },
		secure: false,
		listen: (port, handlers) => {
			const server = Bun.serve({ port, hostname: "127.0.0.1", reusePort: false, ...handlers });
			return { port: server.port ?? port, stop: (force) => void server.stop(force) };
		},
		...options,
	});
	const links: RelayLink[] = [];
	const open = async (
		onStream: (stream: ChannelStream) => void,
		overrides: Partial<RelayLinkOptions> = {},
	): Promise<RelayLink> => {
		const address = parseRelayUrl(relay.url);
		if (!address) throw new Error(`no relay address in ${relay.url}`);
		const keys = await testHostKeys();
		const link = openRelayLink({
			relay: address,
			keys: async () => keys,
			name: "Host",
			onStream,
			...overrides,
		});
		links.push(link);
		return link;
	};
	return {
		dir,
		relay,
		open,
		host: async (onStream: (stream: ChannelStream) => void): Promise<RelayAssignment> =>
			openedLink(await open(onStream, { token: relay.mintPairingToken().token })),
		stop(): void {
			for (const link of links) link.close();
			relay.stop();
			if (!options.dir) rmSync(dir, { recursive: true, force: true });
		},
	};
}
