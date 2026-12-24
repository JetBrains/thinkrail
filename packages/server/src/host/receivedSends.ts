import { createHash } from "node:crypto";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import { loadReceivedSends, RECEIVED_SENDS_LIMIT, saveReceivedSends } from "../persistence";

const log = logger("host");

const SENDS: ReadonlySet<string> = new Set(["session.prompt", "session.steer", "session.followUp"]);

/** The message requests this host took, remembered over a restart, so a resend never runs one twice. */
export class ReceivedSends {
	readonly #ids = new Set(loadReceivedSends());

	/** Runs a request; a message is recorded first, and forgotten when it was refused. */
	async run<T>(
		method: string,
		request: { clientKey: string; id: string; fingerprint: string },
		execute: () => Promise<T>,
	): Promise<T> {
		if (!SENDS.has(method)) return execute();
		const id = createHash("sha256")
			.update(JSON.stringify([request.clientKey, request.id, request.fingerprint]))
			.digest("hex");
		if (this.#ids.has(id)) {
			throw new CodedError(
				"SEND_ALREADY_RECEIVED",
				"The host stopped before it could confirm this message, and did not run it a second time. Check the chat: send it again only if it is missing or its answer was cut.",
			);
		}
		this.#ids.add(id);
		for (const oldest of this.#ids) {
			if (this.#ids.size <= RECEIVED_SENDS_LIMIT) break;
			this.#ids.delete(oldest);
		}
		this.#save();
		try {
			return await execute();
		} catch (error) {
			this.#ids.delete(id);
			this.#save();
			throw error;
		}
	}

	#save(): void {
		try {
			saveReceivedSends([...this.#ids]);
		} catch (error) {
			log.warn("a message was not recorded: a resend after a restart could run it again", error);
		}
	}
}
