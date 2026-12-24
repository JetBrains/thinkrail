import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import { dataDir } from "../persistence";

type JsonFileRead = { found: false } | { found: true; value: unknown };

export function pushDir(): string {
	return join(dataDir(), "push");
}

export function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readJsonFile(path: string): JsonFileRead {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { found: false };
		throw error;
	}
	try {
		return { found: true, value: JSON.parse(text) };
	} catch {
		return { found: true, value: undefined };
	}
}

export function setAside(path: string): void {
	try {
		renameSync(path, `${path}.corrupt-${Date.now()}`);
	} catch {}
}

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, "\t")}\n`;

export function replacePrivateJson(target: string, value: unknown): void {
	writeSecretFile(target, jsonText(value));
}

/** `false` when `target` already exists: the file is never overwritten. */
export function createPrivateJson(target: string, value: unknown): boolean {
	return createSecretFile(target, jsonText(value));
}
