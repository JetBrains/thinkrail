import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { WORKSPACE_TODOS_DIR } from "@thinkrail/shared/paths";
import type { TodoStatus } from "pi-todos/core";
import { PendingEdits, readOptional, readSidecar, strings, writeSidecar } from "./sidecar";

const BASELINE_SUFFIX = ".baselines.json";
const unwrittenShared = new Set<string>();
const deletedSessions = new Set<string>();
const unwritten = new PendingEdits<WindowPatch>();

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
	paused?: string[] | "unknown";
	seal?: Seal;
}

export type Windows = Record<string, WorkWindow>;
type PausePaths = (id: string) => string[] | "unknown";

interface WindowPatch {
	remove?: WorkWindow;
	restore?: WorkWindow;
	checkpoint?: { original: WorkWindow; seal: Seal };
	pause?: true | string[] | "unknown";
	reopen?: boolean;
	wire?: boolean;
}

function baselinePath(root: string, sessionId: string): string {
	return join(root, WORKSPACE_TODOS_DIR, `${sessionId}${BASELINE_SUFFIX}`);
}

function isBaseline(raw: unknown): raw is Baseline {
	if (typeof raw !== "object" || raw === null) return false;
	const o = raw as Record<string, unknown>;
	return (
		strings(o.paths) &&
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
		(paused === undefined || paused === "unknown" || strings(paused)) &&
		(seal === undefined ||
			(strings(seal?.paths) &&
				strings(seal.removed) &&
				Array.isArray(seal.commits) &&
				seal.commits.every((c) => typeof c?.sha === "string" && typeof c.label === "string") &&
				(seal.firstLive === undefined || seal.firstLive === true) &&
				(seal.interrupted === undefined || seal.interrupted === true))) &&
		!!(base || wire || paused || seal)
	);
}

function readDiskWindows(path: string): Windows {
	const text = readSidecar(path);
	if (!text) return {};
	try {
		const items: unknown = JSON.parse(text)?.items;
		if (typeof items !== "object" || !items) return {};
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

export function hasPendingWindowEdits(root: string, sessionId: string): boolean {
	return unwritten.has(baselinePath(root, sessionId));
}

export function rememberWindow(
	root: string,
	sessionId: string,
	id: string,
	patch: WindowPatch,
): void {
	const path = baselinePath(root, sessionId);
	const previous = unwritten.get(path)?.get(id);
	const next = { ...previous, ...patch };
	if (previous?.pause) next.pause = previous.pause;
	if (patch.wire || patch.restore) delete next.remove;
	unwritten.remember(path, id, next);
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

export function newlyDirty(paths: string[], base: Baseline): string[] {
	const before = new Set(base.paths);
	return paths.filter((path) => !before.has(path));
}

export function resumedPaths(paused: WorkWindow["paused"], paths: string[]) {
	if (!paused || !paths.length) return;
	if (paused === "unknown") return paused;
	const dirty = new Set(paths);
	return paused.filter((path) => dirty.has(path));
}

function applyPatch(items: Windows, id: string, patch: WindowPatch, capture?: PausePaths): boolean {
	const current = items[id];
	if (!current && !patch.restore && !patch.wire) return false;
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
		if (patch.pause === true) patch.pause = !next.base.shared && capture ? capture(id) : [];
		if (!next.base.shared && patch.pause.length && next.paused !== "unknown") {
			if (patch.pause === "unknown") next.paused = "unknown";
			else {
				const delta = newlyDirty(patch.pause, next.base);
				if (delta.length) next.paused = [...new Set([...(next.paused ?? []), ...delta])];
			}
		}
		delete next.base;
	}
	if (patch.reopen && next.seal && !next.seal.interrupted)
		next.seal = { ...next.seal, interrupted: true };
	if (patch.wire && !next.base) next.wire = true;
	if (patch.wire && next.paused && capture) {
		const paths = capture(id);
		const kept = paths === "unknown" ? paths : resumedPaths(next.paused, paths);
		if (kept?.length) next.paused = kept;
		else delete next.paused;
	}
	if (patch.wire === false) delete next.wire;
	// Retry deletion only for the removed owner, never a replacement under the same id.
	const removed =
		patch.remove &&
		(next.base?.windowId
			? next.base.windowId === patch.remove.base?.windowId
			: JSON.stringify(next) === JSON.stringify(patch.remove));
	if (!removed && (next.base || next.seal || next.wire || next.paused)) items[id] = next;
	else delete items[id];
	const result = items[id];
	return (
		current?.base !== result?.base ||
		current?.seal !== result?.seal ||
		current?.wire !== result?.wire ||
		current?.paused !== result?.paused
	);
}

export function readWindows(root: string, sessionId: string, capture?: PausePaths): Windows {
	const path = baselinePath(root, sessionId);
	let items: Windows;
	try {
		items = readDiskWindows(path);
	} catch (err) {
		// Freeze the dirt now; subtract the exclusive baseline only once it is readable.
		const shared = hasSharedMarker(path) || hasSharedMarker(join(dirname(path), ".windows"));
		for (const [id, patch] of unwritten.get(path) ?? [])
			if (patch.pause === true) patch.pause = shared ? [] : (capture?.(id) ?? []);
		throw err;
	}
	const patches = unwritten.get(path);
	const hasBase =
		Object.values(items).some((w) => w.base) ||
		(patches && [...patches.values()].some((p) => p.restore?.base));
	const shared =
		hasBase && (hasSharedMarker(path) || hasSharedMarker(join(dirname(path), ".windows")));
	if (deletedSessions.delete(path)) {
		for (const [id, remove] of Object.entries(items))
			rememberWindow(root, sessionId, id, { remove });
	}
	const dirty = unwritten.replay(path, (id, patch) =>
		applyPatch(items, id, patch, shared ? undefined : capture),
	);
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
	return baselinesOf(readWindows(root, sessionId));
}

export function baselinesOf(windows: Windows): Record<string, Baseline> {
	const out: Record<string, Baseline> = {};
	for (const [id, { base }] of Object.entries(windows)) {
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
	if (unwrittenShared.has(marker) || names.includes(".windows.shared")) {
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
	resume?: string,
): (() => void) | undefined {
	const removed = Object.entries(items).filter(([id]) => ids.includes(id));
	if (!removed.length) return;
	const remaining = { ...items };
	for (const [id] of removed) {
		if (!capture) delete remaining[id];
		else if (id === resume) applyPatch(remaining, id, { reopen: true, wire: true }, capture);
		else applyPatch(remaining, id, { pause: true, reopen: true, wire: false }, capture);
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
	writeSidecar(path, Object.keys(items).length ? { version: 2, items } : undefined);
	unwritten.delete(path);
	deletedSessions.delete(path);
	clearSharedMarker(path);
}
