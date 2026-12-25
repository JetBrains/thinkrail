import { expect, test } from "bun:test";
import type { SecureChannel } from "../channel";
import { ChannelError } from "../errors";
import { testIdentity } from "../fixtures/identity";
import { acceptChannel, connectChannel } from "../handshake";
import { memoryTransportPair } from "../transport";
import { keepChannel } from "./keepChannel";

const TAKEN_OVER = 4409;

test("a channel another process took over is asked for quietly, and taken back once it is free", async () => {
	const peer = await testIdentity();
	const { keys } = await testIdentity();
	const accepted: SecureChannel[] = [];
	const asked: boolean[] = [];
	const seen: string[] = [];
	let taken = false;
	const reopened = Promise.withResolvers<void>();
	const kept = keepChannel<null, never>({
		async dial(standby) {
			asked.push(standby);
			if (taken && asked.length < 4) throw new ChannelError("refused", "refused", "in-use");
			const [near, far] = memoryTransportPair();
			const [channel, other] = await Promise.all([
				connectChannel({
					transport: near,
					keys,
					expect: { signingPublicKey: peer.keys.signingPublicKey },
				}),
				acceptChannel({ transport: far, keys: peer.keys, admit: async () => ({ ok: true }) }),
			]);
			accepted.push(other);
			return channel;
		},
		answer: () => ({ open: null }),
		ended: (event) => (event.code === TAKEN_OVER ? "standby" : undefined),
		onStandby: () => seen.push("standby"),
		onState(state) {
			seen.push(state.kind);
			if (state.kind !== "open") return;
			if (taken) reopened.resolve();
			else {
				taken = true;
				setTimeout(() => accepted[0]?.close(TAKEN_OVER, "replaced"), 5);
			}
		},
		inUse: "in-use",
		standbyMs: 10,
	});
	await reopened.promise;
	expect(asked).toEqual([false, true, true, true]);
	expect(seen).toEqual(["connecting", "open", "standby", "open"]);
	kept.close();
	expect(seen.at(-1)).toBe("stopped");
});

test("a waiting process outlasts a peer out of reach, and stops once the peer no longer admits it", async () => {
	for (const last of [
		new ChannelError("refused", "refused", "unpaired"),
		new ChannelError("identity_mismatch"),
	]) {
		const peer = await testIdentity();
		const { keys } = await testIdentity();
		const failures = [
			new ChannelError("refused", "refused", "in-use"),
			new ChannelError("closed"),
			new ChannelError("timeout"),
			last,
		];
		let asked = 0;
		const stopped = Promise.withResolvers<string>();
		keepChannel<null, never>({
			async dial(standby) {
				if (standby) {
					asked += 1;
					throw failures.shift() ?? new Error("asked after it stopped");
				}
				const [near, far] = memoryTransportPair();
				const [channel, other] = await Promise.all([
					connectChannel({
						transport: near,
						keys,
						expect: { signingPublicKey: peer.keys.signingPublicKey },
					}),
					acceptChannel({ transport: far, keys: peer.keys, admit: async () => ({ ok: true }) }),
				]);
				setTimeout(() => other.close(TAKEN_OVER, "replaced"), 5);
				return channel;
			},
			answer: () => ({ open: null }),
			ended: (event) => (event.code === TAKEN_OVER ? "standby" : undefined),
			onState(state) {
				if (state.kind === "stopped") stopped.resolve(state.stop);
			},
			inUse: "in-use",
			standbyMs: 5,
		});
		expect(await stopped.promise).toBe(last.code);
		await Bun.sleep(30);
		expect(asked).toBe(4);
	}
});
