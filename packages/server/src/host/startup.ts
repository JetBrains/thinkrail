import { logger } from "../log";

const log = logger("host");

/** Hands over how to undo a step of the start that just succeeded. */
export type OnStartFailure = (undo: () => void) => void;

/** Runs `start`; when any step of it fails, undoes the ones before it, last first, and rejects with that failure. */
export async function cleanStart<T>(start: (onFailure: OnStartFailure) => Promise<T>): Promise<T> {
	const undos: (() => void)[] = [];
	try {
		return await start((undo) => undos.push(undo));
	} catch (error) {
		for (const undo of undos.reverse()) {
			try {
				undo();
			} catch (failure) {
				log.warn("a failed start could not be undone in full", failure);
			}
		}
		throw error;
	}
}
