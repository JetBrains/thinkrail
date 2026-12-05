/// <reference path="./procfs.d.ts" />

import { execFile } from "node:child_process";
import {
	linkSync,
	lstatSync,
	mkdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import processMountinfo from "@stroncium/procfs/lib/parsers/processMountinfo.js";
import procfsParsers from "@stroncium/procfs/lib/parsers.js";
import { CodedError } from "@thinkrail/shared/codedError";
import trash from "trash";

if (!Object.hasOwn(procfsParsers, "processMountinfo")) {
	Object.defineProperty(procfsParsers, "processMountinfo", { value: processMountinfo });
}

export type TrashImplementation = (
	input: string | readonly string[],
	options?: { readonly glob?: boolean },
) => Promise<void>;

export interface ClaimedEntry {
	readonly parent: string;
	readonly dev: bigint;
	readonly ino: bigint;
}

export interface BundledTrashHelpers {
	readonly macos: string;
	readonly windows: string;
}

let bundledHelpers: BundledTrashHelpers | undefined;
let testImplementation: TrashImplementation | undefined;

export function setTrashImplementationForTests(
	implementation: TrashImplementation | undefined,
): void {
	testImplementation = implementation;
}

export function setBundledTrashHelpers(helpers: BundledTrashHelpers): void {
	bundledHelpers = helpers;
}

const execFileAsync = promisify(execFile);

function defaultTrashImplementation(): TrashImplementation {
	const helper =
		process.platform === "darwin"
			? bundledHelpers?.macos
			: process.platform === "win32"
				? bundledHelpers?.windows
				: undefined;
	if (!helper) return trash;
	return async (input) => {
		const paths = typeof input === "string" ? [input] : [...input];
		await Promise.all(paths.map((path) => execFileAsync(helper, [path], { windowsHide: true })));
	};
}

export async function trashFile(
	path: string,
	implementation: TrashImplementation = testImplementation ?? defaultTrashImplementation(),
): Promise<void> {
	await implementation(path, { glob: false });
}

function recoveryError(error: unknown, recovery: string): Error {
	const message = error instanceof Error ? error.message : String(error);
	return new Error(`${message} The claimed file was preserved at ${recovery}.`, { cause: error });
}

function restoreClaim(claim: string, path: string): void {
	const claimed = lstatSync(claim);
	if (claimed.isDirectory()) {
		renameSync(claim, path);
		return;
	}
	if (claimed.isSymbolicLink()) symlinkSync(readlinkSync(claim), path);
	else linkSync(claim, path);
	rmSync(claim, { force: true });
}

function assertClaimed(claim: string, folder: string, expected: ClaimedEntry): void {
	const claimed = lstatSync(claim, { bigint: true });
	if (
		claimed.dev !== expected.dev ||
		claimed.ino !== expected.ino ||
		realpathSync(dirname(claim)) !== join(expected.parent, basename(folder))
	) {
		throw new CodedError(
			"ENTRY_CHANGED",
			"The entry changed while it was being moved to the trash, so it was left in place.",
		);
	}
}

function removeClaimFolder(folder: string): void {
	try {
		rmdirSync(folder);
	} catch {
		return;
	}
}

export async function claimAndTrashFile(
	path: string,
	folder: string,
	recovery: string,
	expected: ClaimedEntry,
): Promise<string> {
	mkdirSync(folder, { mode: 0o700 });
	const claim = join(folder, basename(path));
	try {
		renameSync(path, claim);
	} catch (error) {
		removeClaimFolder(folder);
		throw error;
	}
	try {
		assertClaimed(claim, folder, expected);
		await trashFile(claim);
	} catch (error) {
		if (lstatSync(claim, { throwIfNoEntry: false })) {
			try {
				restoreClaim(claim, path);
			} catch {
				renameSync(folder, recovery);
				throw recoveryError(error, join(recovery, basename(path)));
			}
		}
		removeClaimFolder(folder);
		throw error;
	}
	removeClaimFolder(folder);
	return claim;
}
