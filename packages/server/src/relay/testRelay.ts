import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChannelStream, createChannelKeys } from "@thinkrail/channel";
import { base64UrlToBytes, parseRelayUrl } from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import type { RelayLimits } from "./limits";
import { openRelayLink } from "./link";
import type { RelayAssignment } from "./protocol";
import { startRelay } from "./relay";

/** A relay without TLS on loopback, and stand-in hosts linked to it that answer streams as a test says. */
export async function testRelay(
	options: { limits?: Partial<RelayLimits>; now?: () => number } = {},
) {
	const dir = mkdtempSync(join(tmpdir(), "trpi-relay-"));
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	const relay = await startRelay({
		dir,
		publicHost: "127.0.0.1",
		port: 0,
		hostPorts: { first, last: first + 3 },
		secure: false,
		listen: (port, handlers) => {
			const server = Bun.serve({ port, hostname: "127.0.0.1", ...handlers });
			return { port: server.port ?? port, stop: (force) => void server.stop(force) };
		},
		...options,
	});
	const links: { close(): void }[] = [];
	return {
		async host(onStream: (stream: ChannelStream) => void): Promise<RelayAssignment> {
			const address = parseRelayUrl(relay.url);
			if (!address) throw new Error(`no relay address in ${relay.url}`);
			const pair = generateKeyPairSync("ed25519");
			const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
			const keys = await createChannelKeys({
				signingPublicKey: base64UrlToBytes(publicKey) ?? new Uint8Array(),
				sign: async (message) => new Uint8Array(sign(null, message, pair.privateKey)),
			});
			return new Promise((resolve, reject) => {
				const link = openRelayLink({
					relay: address,
					keys: async () => keys,
					name: "Host",
					token: relay.mintPairingToken().token,
					onStream,
				});
				links.push(link);
				link.onState((state) => {
					if (state.kind === "open") resolve(state.assignment);
					else if (state.kind === "stopped") reject(new Error(`the link stopped: ${state.reason}`));
				});
			});
		},
		stop(): void {
			for (const link of links) link.close();
			relay.stop();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
