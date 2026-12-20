import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import type { TodoStatus } from "pi-todos/core";
import { readOptional, readSidecar } from "./sidecar";

const BASELINE_SUFFIX = ".baselines.json";
const unwrittenShared = new Set<string>();
const deletedSessions = new Set<string>();
const unwritten = new Map<string, Map<string, WindowPatch>>();

export interface Baseline {
	paths: string[];
	head: string | null;
	shared?: boolean;
	windowId?: string;
}

export interface Seal {
	commits: { sha: string; label: string }[];
	paths: string[];
	removed: string[];
	firstLive?: true;
	interrupted?: boolean;
}

export interface WorkWindow {
	base?: Baseline;
	wire?: boolean;
	paused?: string[];
	seal?: Seal;
}

export type Windows = Record<string, WorkWindow>;
type PausePaths = (id: string, base: Baseline) => string[];

interface WindowPatch {
	remove?: WorkWindow;
	restore?: WorkWindow;
	checkpoint?: { original: WorkWindow; seal: Seal };
	pause?: true | string[];
	reopen?: boolean;
	wire?: boolean;
}

function baselinePath(root: string, sessionId: string): string {
	return join(root, WORKSPACE_TODOS_DIR, `${sessionId}${BASELINE_SUFFIX}`);
}

function paths(raw: unknown): raw is string[] {
	return Array.isArray(raw) && raw.every((p) => typeof p === "string");
}

function isBaseline(raw: unknown): raw is Baseline {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		paths(o.paths) &&
		(o.head === null || typeof o.head === "string") &&
		(o.windowId === undefined || typeof o.windowId === "string") &&
		(o.shared === undefined || typeof o.shared === "boolean")
	);
}

function isWindow(raw: unknown): raw is WorkWindow {
	if (typeof raw !== "object" || raw === null) return false;
	const { base, wire, paused, seal } = raw as WorkWindow;
	return (
		(base === undefined || isBaseline(base)) &&
		(wire === undefined || wire === true) &&
		(paused === undefined || paths(paused)) &&
		(seal === undefined ||
			(paths(seal?.paths) &&
				paths(seal.removed) &&
				Array.isArray(seal.commits) &&
				seal.commits.every((c) => typeof c?.sha === "string" && typeof c.label === "string") &&
				(seal.firstLive === undefined || seal.firstLive === true) &&
				(seal.interrupted === undefined || seal.interrupted === true))) &&
		!!(base || wire || paused || seal)
	);
}

function readDiskWindows(path: string): Windows {
	const text = readSidecar(path);
	if (text === undefined) return {};
	try {
		const items: unknown = JSON.parse(text)?.items;
		if (typeof items !== "object" || items === null) return {};
		const out: Windows = {};
		for (const [id, value] of Object.entries(items)) {
			if (isBaseline(value)) out[id] = { base: value };
			else if (isWindow(value)) out[id] = value;
		}
		return out;
	} catch {
		return {};
	}
}

export function rememberWindow(
	root: string,
	sessionId: string,
	id: string,
	patch: WindowPatch,
): void {
	const path = baselinePath(root, sessionId);
	const changes = unwritten.get(path) ?? new Map<string, WindowPatch>();
	const previous = changes.get(id);
	const next = { ...previous, ...patch };
	if (previous?.pause) next.pause = previous.pause;
	if (patch.wire || patch.restore) delete next.remove;
	changes.set(id, next);
	unwritten.set(path, changes);
}

export function observeWindow(
	root: string,
	sessionId: string,
	id: string,
	status: TodoStatus,
	wire = false,
): void {
	rememberWindow(root, sessionId, id, {
		...(status === "pending" && { pause: true }),
		...(status !== "done" && { reopen: true }),
		...(status !== "in_progress" ? { wire: false } : wire && { wire: true }),
	});
}

function applyPatch(items: Windows, id: string, patch: WindowPatch, capture?: PausePaths): boolean {
	const current = items[id];
	const next = { ...(patch.restore ?? current) };
	const { checkpoint } = patch;
	if (
		checkpoint &&
		next.base?.windowId === checkpoint.original.base?.windowId &&
		next.base?.head === checkpoint.original.base?.head &&
		JSON.stringify(next.base?.paths ?? next.paused) ===
			JSON.stringify(checkpoint.original.base?.paths ?? checkpoint.original.paused)
	) {
		delete next.base;
		delete next.paused;
		next.seal = checkpoint.seal;
	}
	if (patch.pause && next.base) {
		if (patch.pause === true) patch.pause = capture?.(id, next.base) ?? [];
		if (patch.pause.length) next.paused = [...new Set([...(next.paused ?? []), ...patch.pause])];
		delete next.base;
	}
	if (patch.reopen && next.seal) next.seal = { ...next.seal, interrupted: true };
	if (patch.wire && !next.base) next.wire = true;
	if (patch.wire === false) delete next.wire;
	// Retry deletion only for the removed owner, never a replacement under the same id.
	const removed =
		patch.remove &&
		(next.base?.windowId
			? next.base.windowId === patch.remove.base?.windowId
			: JSON.stringify(next) === JSON.stringify(patch.remove));
	if (!removed && (next.base || next.seal || next.wire || next.paused)) items[id] = next;
	else delete items[id];
	return JSON.stringify(current) !== JSON.stringify(items[id]);
}

export function readWindows(root: string, sessionId: string, capture?: PausePaths): Windows {
	const path = baselinePath(root, sessionId);
	let items: Windows;
	try {
		items = readDiskWindows(path);
	} catch (err) {
		// Never sample later dirt for an interruption we could not classify.
		for (const patch of unwritten.get(path)?.values() ?? [])
			if (patch.pause === true) patch.pause = [];
		throw err;
	}
	const shared = hasSharedMarker(path) || hasSharedMarker(join(dirname(path), ".windows"));
	if (deletedSessions.delete(path)) {
		for (const [id, remove] of Object.entries(items))
			rememberWindow(root, sessionId, id, { remove });
	}
	const changes = unwritten.get(path);
	let dirty = false;
	if (changes) {
		for (const [id, patch] of changes) {
			if (applyPatch(items, id, patch, shared ? undefined : capture)) dirty = true;
			else changes.delete(id);
		}
		if (!dirty) unwritten.delete(path);
	}
	if (shared) {
		for (const { base } of Object.values(items)) if (base) base.shared = true;
	}
	if (dirty) {
		try {
			writeWindows(root, sessionId, items);
		} catch {
			// The observed transition still wins over stale disk state until a write succeeds.
		}
	}
	return items;
}

export function readBaselines(root: string, sessionId: string): Record<string, Baseline> {
	const out: Record<string, Baseline> = {};
	for (const [id, { base }] of Object.entries(readWindows(root, sessionId))) {
		if (base) out[id] = base;
	}
	return out;
}

export function otherSessionWindows(root: string, sessionId: string): boolean {
	const owners = otherOwners(root, sessionId);
	return (
		!owners ||
		owners.some((owner) => Object.values(readWindows(root, owner)).some((w) => w.base || w.wire))
	);
}

export function markOtherSessionWindowsShared(root: string, sessionId: string): boolean {
	const owners = otherOwners(root, sessionId);
	if (!owners) {
		markShared(join(root, WORKSPACE_TODOS_DIR, ".windows"));
		return true;
	}
	let shared = false;
	for (const owner of owners) {
		if (markSessionWindowsShared(root, owner)) shared = true;
	}
	return shared;
}

export function markSessionWindowsShared(
	root: string,
	sessionId: string,
	exceptId?: string,
): boolean {
	try {
		const items = readWindows(root, sessionId);
		const open = Object.entries(items).filter(([id, w]) => id !== exceptId && (w.base || w.wire));
		if (!open.length) return false;
		if (open.some(([, w]) => w.base && !w.base.shared)) {
			for (const [, { base }] of open) if (base) base.shared = true;
			writeWindows(root, sessionId, items);
		}
	} catch {
		markSessionWindowsSharedOnRecovery(root, sessionId);
	}
	return true;
}

export function markSessionWindowsSharedOnRecovery(root: string, sessionId: string): void {
	markShared(baselinePath(root, sessionId));
}

function hasSharedMarker(path: string): boolean {
	return unwrittenShared.has(path) || existsSync(`${path}.shared`);
}

function markShared(path: string): void {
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

function otherOwners(root: string, sessionId: string): string[] | undefined {
	const dir = join(root, WORKSPACE_TODOS_DIR);
	let names: string[];
	try {
		names = readOptional(() => readdirSync(dir)) ?? [];
	} catch {
		return undefined;
	}
	const owners = new Set(
		names
			.filter((n) => n.endsWith(BASELINE_SUFFIX))
			.map((n) => n.slice(0, -BASELINE_SUFFIX.length)),
	);
	for (const path of unwritten.keys()) {
		if (dirname(path) === dir) owners.add(basename(path, BASELINE_SUFFIX));
	}
	const marker = join(dir, ".windows");
	if (hasSharedMarker(marker)) {
		for (const owner of owners) markSessionWindowsSharedOnRecovery(root, owner);
		clearSharedMarker(marker);
	}
	owners.delete(sessionId);
	return [...owners];
}

export function discardWindows(
	root: string,
	sessionId: string,
	items: Windows,
	ids: string[],
	capture?: PausePaths,
): (() => void) | undefined {
	const removed = Object.entries(items).filter(([id]) => ids.includes(id));
	if (!removed.length) return;
	const remaining = { ...items };
	for (const [id] of removed) {
		if (capture) applyPatch(remaining, id, { pause: true, reopen: true, wire: false }, capture);
		else delete remaining[id];
	}
	writeWindows(root, sessionId, remaining);
	return () => {
		try {
			writeWindows(root, sessionId, items);
		} catch {
			for (const [id, original] of removed)
				rememberWindow(root, sessionId, id, { restore: original });
		}
	};
}

export function removeSessionBaselines(root: string, sessionId: string): void {
	const path = baselinePath(root, sessionId);
	unwritten.delete(path);
	try {
		writeWindows(root, sessionId, {});
	} catch {
		// Snapshot the deleted owners now, or on recovery if the sidecar is unreadable too.
		deletedSessions.add(path);
		try {
			readWindows(root, sessionId);
		} catch {}
	}
}

export function writeWindows(root: string, sessionId: string, items: Windows): void {
	const path = baselinePath(root, sessionId);
	if (Object.keys(items).length === 0) {
		rmSync(path, { force: true });
	} else {
		const file = { version: 2, items };
		mkdirSync(dirname(path), { recursive: true });
		const tmp = `${path}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(file, null, "\t")}\n`, "utf8");
		renameSync(tmp, path);
	}
	unwritten.delete(path);
	deletedSessions.delete(path);
	clearSharedMarker(path);
}
