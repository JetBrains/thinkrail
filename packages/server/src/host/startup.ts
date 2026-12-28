import { logger } from "../log";

const log = logger("host");

export type OnStartFailure = (undo: () => void) => void;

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
