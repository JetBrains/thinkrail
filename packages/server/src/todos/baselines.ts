import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import { readSidecar } from "./sidecar";

const BASELINE_SUFFIX = ".baselines.json";
const unwrittenShared = new Set<string>();

export interface Baseline {
	paths: string[];
	head: string | null;
	shared?: boolean;
}

interface BaselineFile {
	version: 1;
	items: Record<string, Baseline>;
}

function baselinePath(root: string, sessionId: string): string {
	return join(root, WORKSPACE_TODOS_DIR, `${sessionId}${BASELINE_SUFFIX}`);
}

function isBaseline(raw: unknown): raw is Baseline {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		Array.isArray(o.paths) &&
		o.paths.every((p) => typeof p === "string") &&
		(o.head === null || typeof o.head === "string") &&
		(o.shared === undefined || typeof o.shared === "boolean")
	);
}

export function readBaselines(root: string, sessionId: string): Record<string, Baseline> {
	const path = baselinePath(root, sessionId);
	const text = readSidecar(path);
	if (text === undefined) return {};
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return {};
		const items = (parsed as Record<string, unknown>).items;
		if (typeof items !== "object" || items === null) return {};
		const out: Record<string, Baseline> = {};
		const shared = unwrittenShared.has(path) || existsSync(`${path}.shared`);
		for (const [id, value] of Object.entries(items)) {
			if (!isBaseline(value)) continue;
			if (shared) value.shared = true;
			out[id] = value;
		}
		return out;
	} catch {
		return {};
	}
}

export function otherSessionWindows(root: string, sessionId: string): boolean {
	return otherOwners(root, sessionId).some(
		(owner) => Object.keys(readBaselines(root, owner)).length > 0,
	);
}

export function markOtherSessionWindowsShared(root: string, sessionId: string): boolean {
	let shared = false;
	for (const owner of otherOwners(root, sessionId)) {
		try {
			const items = readBaselines(root, owner);
			const open = Object.values(items);
			if (!open.length) continue;
			shared = true;
			if (open.every((b) => b.shared)) continue;
			for (const baseline of open) baseline.shared = true;
			writeBaselines(root, owner, items);
		} catch {
			// Never overwrite an unreadable sibling. It may recover only after our window closes.
			shared = true;
			markSessionWindowsSharedOnRecovery(root, owner);
		}
	}
	return shared;
}

export function markSessionWindowsSharedOnRecovery(root: string, sessionId: string): void {
	const path = baselinePath(root, sessionId);
	try {
		writeFileSync(`${path}.shared`, "", { flag: "wx" });
	} catch {
		unwrittenShared.add(path);
	}
}

function clearSharedMarker(path: string): void {
	unwrittenShared.delete(path);
	try {
		if (existsSync(`${path}.shared`)) rmSync(`${path}.shared`, { force: true });
	} catch {}
}

function otherOwners(root: string, sessionId: string): string[] {
	try {
		return readdirSync(join(root, WORKSPACE_TODOS_DIR))
			.filter((n) => n.endsWith(BASELINE_SUFFIX))
			.map((n) => n.slice(0, -BASELINE_SUFFIX.length))
			.filter((owner) => owner !== sessionId);
	} catch {
		return [];
	}
}

export function dropItemBaseline(root: string, sessionId: string, id: string): void {
	const items = readBaselines(root, sessionId);
	if (items[id] === undefined) return;
	delete items[id];
	writeBaselines(root, sessionId, items);
}

export function removeSessionBaselines(root: string, sessionId: string): void {
	try {
		const path = baselinePath(root, sessionId);
		rmSync(path, { force: true });
		clearSharedMarker(path);
	} catch {}
}

export function writeBaselines(
	root: string,
	sessionId: string,
	items: Record<string, Baseline>,
): void {
	const path = baselinePath(root, sessionId);
	if (Object.keys(items).length === 0) {
		rmSync(path, { force: true });
		clearSharedMarker(path);
		return;
	}
	const file: BaselineFile = { version: 1, items };
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(file, null, "\t")}\n`, "utf8");
	renameSync(tmp, path);
	clearSharedMarker(path);
}
