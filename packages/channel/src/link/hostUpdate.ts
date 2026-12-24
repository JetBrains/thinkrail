import {
	decodeChannelAdmission,
	decodeHostUpdateAnswer,
	UPDATE_STREAM_KIND,
} from "@thinkrail/contracts";
import type { SecureChannel } from "../channel";
import { readStreamMessages } from "../messages";
import { type HostDialOptions, hostDialer } from "./dial";

const ANSWER_TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 64 * 1024;

function askForUpdate(channel: SecureChannel, timeoutMs: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const fail = (message: string) => reject(new Error(message));
		const timer = setTimeout(() => fail("the host did not answer the update request"), timeoutMs);
		channel.onClose(() => {
			clearTimeout(timer);
			fail("the host closed the channel");
		});
		const stream = channel.openStream(UPDATE_STREAM_KIND);
		stream.onReset(() => fail("the host refused the update stream"));
		readStreamMessages(stream, MAX_ANSWER_BYTES, (message) => {
			const answer = typeof message === "string" ? decodeHostUpdateAnswer(message) : null;
			if (answer?.ok) resolve();
			else fail(answer?.error ?? "the host's answer to the update request is malformed");
		});
		stream.end();
	});
}

/** Asks a host of another release to update itself, over the channel it keeps open for that alone. */
export async function requestHostUpdate(options: HostDialOptions): Promise<void> {
	const channel = await hostDialer(options)();
	try {
		const admission = decodeChannelAdmission(channel.peer.payload);
		if (admission && admission.refused === undefined) return;
		await askForUpdate(channel, options.timeoutMs ?? ANSWER_TIMEOUT_MS);
	} finally {
		channel.close();
	}
}
