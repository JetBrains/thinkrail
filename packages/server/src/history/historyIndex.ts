import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { HistorySearchResult, HistorySort, MessageHit, PromptHit } from "@thinkrail/contracts";
import { MAX_HISTORY_LIMIT, MAX_HISTORY_QUERY_LENGTH } from "@thinkrail/contracts";
import { extractSession, type HistoryEntry } from "./extract";
import {
	type HistoryRange,
	isEmptyHistoryQuery,
	matchHistoryQuery,
	parseHistoryQuery,
} from "./fuzzy";

interface SessionRecord {
	sessionId: string;
	cwd: string;
	title?: string;
	path: string;
	mtimeMs: number;
	size: number;
	entries: HistoryEntry[];
}

export type HistoryState = "cold" | "refreshing" | "ready";

export interface HistorySession {
	readonly sessionId: string;
	readonly cwd: string;
	readonly title?: string;
	readonly entries: readonly HistoryEntry[];
}

const REVALIDATE_MS = 2000;
const COLD_BUILD_BUDGET_MS = 150;
const SNIPPET_RADIUS = 60;

export function clampLimit(limit: number | undefined): number {
	if (typeof limit !== "number" || !Number.isFinite(limit)) return 50;
	return Math.max(0, Math.min(MAX_HISTORY_LIMIT, Math.floor(limit)));
}

export function makeSnippet(
	text: string,
	focus: HistoryRange | null,
	ranges: readonly HistoryRange[] = [],
	radius = SNIPPET_RADIUS,
): { snippet: string; ranges: HistoryRange[] } {
	const start = focus ? Math.max(0, focus[0] - radius) : 0;
	const end = focus ? Math.min(text.length, focus[1] + radius) : Math.min(text.length, radius * 2);
	const prefix = start > 0 ? "…" : "";
	const suffix = end < text.length ? "…" : "";
	const shift = prefix.length - start;
	const shown: HistoryRange[] = [];
	for (const [from, to] of ranges) {
		if (to <= start || from >= end) continue;
		shown.push([Math.max(from, start) + shift, Math.min(to, end) + shift]);
	}
	return { snippet: `${prefix}${text.slice(start, end)}${suffix}`, ranges: shown };
}

interface Ranked<T> {
	readonly hit: T;
	readonly score: number;
}

function byRecency<T extends PromptHit>(a: Ranked<T>, b: Ranked<T>): number {
	return b.hit.timestamp - a.hit.timestamp;
}

function byScore<T extends PromptHit>(a: Ranked<T>, b: Ranked<T>): number {
	return b.score - a.score || byRecency(a, b);
}

async function listJsonl(dir: string): Promise<string[]> {
	try {
		return (await readdir(dir)).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f));
	} catch {
		return [];
	}
}

export class HistoryIndex {
	private readonly records = new Map<string, SessionRecord>();
	private building: Promise<void> | null = null;
	private built = false;
	private lastCheck = 0;
	private readonly sessionDir: string | undefined;

	constructor(sessionDir?: string) {
		this.sessionDir = sessionDir;
	}

	private async listFiles(): Promise<string[]> {
		if (this.sessionDir) return listJsonl(this.sessionDir);
		const root = join(getAgentDir(), "sessions");
		let subdirs: string[] = [];
		try {
			subdirs = (await readdir(root, { withFileTypes: true }))
				.filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
				.map((entry) => join(root, entry.name));
		} catch {
			return [];
		}
		const files: string[] = [];
		for (const dir of subdirs) files.push(...(await listJsonl(dir)));
		return files;
	}

	private async loadRecord(path: string, mtimeMs: number, size: number): Promise<void> {
		try {
			const session = extractSession(await readFile(path, "utf8"));
			if (!session) {
				this.records.delete(path);
				return;
			}
			this.records.set(path, {
				sessionId: session.id,
				cwd: session.cwd,
				path,
				mtimeMs,
				size,
				entries: session.entries,
				...(session.title ? { title: session.title } : {}),
			});
		} catch {
			this.records.delete(path);
		}
	}

	private async refresh(): Promise<void> {
		const files = await this.listFiles();
		const seen = new Set<string>(files);
		for (const path of files) {
			let mtimeMs = 0;
			let size = 0;
			try {
				({ mtimeMs, size } = await stat(path));
			} catch {
				continue;
			}
			const rec = this.records.get(path);
			if (rec && rec.mtimeMs === mtimeMs && rec.size === size) continue;
			await this.loadRecord(path, mtimeMs, size);
		}
		for (const path of this.records.keys()) if (!seen.has(path)) this.records.delete(path);
		this.built = true;
	}

	private ensureFresh(): void {
		const now = Date.now();
		if (!this.building && (!this.built || now - this.lastCheck > REVALIDATE_MS)) {
			this.lastCheck = now;
			this.building = this.refresh()
				.catch(() => {})
				.finally(() => {
					this.building = null;
				});
		}
	}

	private async freshen(): Promise<boolean> {
		const wasCold = !this.built;
		this.ensureFresh();
		if (this.building && wasCold) {
			await Promise.race([this.building, Bun.sleep(COLD_BUILD_BUDGET_MS)]);
		}
		return !this.built || this.building !== null;
	}

	async sessions(): Promise<{ sessions: readonly HistorySession[]; state: HistoryState }> {
		this.ensureFresh();
		if (this.building) await Promise.race([this.building, Bun.sleep(COLD_BUILD_BUDGET_MS)]);
		const state = !this.built ? "cold" : this.building ? "refreshing" : "ready";
		return { sessions: [...this.records.values()], state };
	}

	async search(input: {
		query: string;
		limit?: number;
		sort?: HistorySort;
		filter: (cwd: string, sessionId: string) => boolean;
		labels: (cwd: string) => { workspaceId?: string; projectId?: string };
	}): Promise<HistorySearchResult> {
		const indexing = await this.freshen();

		const limit = clampLimit(input.limit);
		const query = parseHistoryQuery(input.query.slice(0, MAX_HISTORY_QUERY_LENGTH));
		const emptyQuery = isEmptyHistoryQuery(query);
		const order = emptyQuery || input.sort === "recency" ? byRecency : byScore;

		const promptCandidates: Ranked<PromptHit>[] = [];
		const messageCandidates: Ranked<MessageHit>[] = [];

		for (const rec of this.records.values()) {
			if (!input.filter(rec.cwd, rec.sessionId)) continue;
			const scope = input.labels(rec.cwd);
			for (const entry of rec.entries) {
				if (emptyQuery && entry.role !== "user") continue;
				const match = emptyQuery ? null : matchHistoryQuery(query, entry.text);
				if (!emptyQuery && !match) continue;
				const ranges = match && match.ranges.length > 0 ? { ranges: match.ranges } : {};
				const hit: PromptHit = {
					text: entry.text,
					timestamp: entry.timestamp,
					sessionId: rec.sessionId,
					cwd: rec.cwd,
					messageIndex: entry.messageIndex,
					anchorText: entry.text.slice(0, 120),
					...ranges,
					...(rec.title ? { sessionTitle: rec.title } : {}),
					...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
					...(scope.projectId ? { projectId: scope.projectId } : {}),
				};
				const score = match?.score ?? 0;
				if (entry.role === "user") promptCandidates.push({ hit, score });
				if (match && entry.role === "assistant") {
					const snippet = makeSnippet(entry.text, match.focus, match.ranges);
					messageCandidates.push({
						score,
						hit: {
							...hit,
							role: entry.role,
							snippet: snippet.snippet,
							...(snippet.ranges.length > 0 ? { snippetRanges: snippet.ranges } : {}),
							messageIndex: entry.messageIndex,
							anchorText: entry.text.slice(0, 120),
						},
					});
				}
			}
		}

		promptCandidates.sort(byRecency);
		const seenKeys = new Set<string>();
		const dedupedPrompts: Ranked<PromptHit>[] = [];
		for (const p of promptCandidates) {
			const key = p.hit.text.trim().replace(/\s+/g, " ");
			if (seenKeys.has(key)) continue;
			seenKeys.add(key);
			dedupedPrompts.push(p);
		}
		dedupedPrompts.sort(order);
		messageCandidates.sort(order);

		return {
			prompts: dedupedPrompts.slice(0, limit).map((p) => p.hit),
			messages: messageCandidates.slice(0, limit).map((m) => m.hit),
			promptTotal: dedupedPrompts.length,
			messageTotal: messageCandidates.length,
			indexing,
		};
	}
}

let instance: HistoryIndex | null = null;

export function getHistoryIndex(): HistoryIndex {
	if (!instance) instance = new HistoryIndex();
	return instance;
}
