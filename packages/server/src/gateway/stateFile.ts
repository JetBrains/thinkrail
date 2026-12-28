import { CodedError } from "@thinkrail/shared/codedError";
import { readSecretFile } from "@thinkrail/shared/secretFile";

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export function stateUnreadable(path: string): never {
	throw new CodedError(
		"GATEWAY_STATE_UNREADABLE",
		`${path} cannot be read, and the gateway does not start on a guess. Restore the file from a backup.`,
	);
}

export function readStateFile(path: string): Record<string, unknown> | null {
	let stored: unknown;
	try {
		const text = readSecretFile(path);
		if (text === null) return null;
		stored = JSON.parse(text);
	} catch {
		return stateUnreadable(path);
	}
	return isObject(stored) ? stored : stateUnreadable(path);
}
