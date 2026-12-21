import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { ChatHighlight, CodeTokenRange } from "./chatHighlighter";
import { codeLanguageId } from "./codeLanguages";
import type { HighlightReply, HighlightRequest } from "./highlighter.worker";
import {
	assembleHighlight,
	escapeHtml,
	HIGHLIGHT_PRE_END,
	type HighlightLines,
} from "./highlightHtml";

interface HighlightWorker {
	postMessage(request: HighlightRequest): void;
	terminate(): void;
}

export interface HighlightWorkerEvents {
	reply(reply: HighlightReply): void;
	fail(): void;
}

interface HighlightClientDeps {
	spawn(events: HighlightWorkerEvents): HighlightWorker | null;
}

interface Call {
	code: string;
	lang: string;
	resolve(html: string | null): void;
}

interface Slot {
	inFlight: number | null;
	waiting: Call | null;
}

interface InFlight extends Call {
	owner: string;
}

interface CacheEntry {
	html: string;
	chars: number;
	owner: string;
}

type CodeTokens = readonly CodeTokenRange[] | null;

interface TokenCall {
	code: string;
	lang: string;
	resolve(tokens: CodeTokens): void;
}

export type { CodeTokenRange };

export const HIGHLIGHT_CACHE_MAX_ENTRIES = 256;
export const HIGHLIGHT_CACHE_MAX_CHARS = 4_000_000;
export const CODE_TOKEN_MAX_CHARS = 20_000;
const TOKEN_NAME = /^[a-z][a-z-]*$/;

const PLAIN_LANGUAGES = new Set(["mermaid", "plain", "plaintext", "text", "txt"]);

export function chatLanguageId(value: string) {
	const name = value.trim().toLowerCase();
	if (!name || PLAIN_LANGUAGES.has(name)) return null;
	return codeLanguageId(name) ?? name;
}

export function createHighlightClient({ spawn }: HighlightClientDeps) {
	const cache = new Map<string, CacheEntry>();
	const owned = new Map<string, string>();
	let cacheChars = 0;
	const slots = new Map<string, Slot>();
	const inFlight = new Map<number, InFlight>();
	const rendered = new Map<string, string[]>();
	const tokenSlots = new Map<string, { inFlight: number; waiting: TokenCall | null }>();
	const tokenFlight = new Map<number, { key: string; call: TokenCall }>();
	let nextId = 0;
	let worker: HighlightWorker | null = null;
	let workerFailed = false;

	function cacheKey(code: string, lang: string) {
		return `${lang}\0${code}`;
	}

	function dropEntry(id: string) {
		const entry = cache.get(id);
		if (!entry) return;
		cache.delete(id);
		cacheChars -= entry.chars;
		if (owned.get(entry.owner) === id) owned.delete(entry.owner);
	}

	function readCache(id: string) {
		const entry = cache.get(id);
		if (!entry) return null;
		cache.delete(id);
		cache.set(id, entry);
		return entry.html;
	}

	function writeCache(code: string, lang: string, html: string, owner: string) {
		const id = cacheKey(code, lang);
		const previous = owned.get(owner);
		if (previous !== undefined) dropEntry(previous);
		dropEntry(id);
		const entry: CacheEntry = { html, chars: code.length + html.length, owner };
		if (entry.chars > HIGHLIGHT_CACHE_MAX_CHARS / 4) return;
		cache.set(id, entry);
		cacheChars += entry.chars;
		owned.set(owner, id);
		for (const oldest of cache.keys()) {
			if (cache.size <= HIGHLIGHT_CACHE_MAX_ENTRIES && cacheChars <= HIGHLIGHT_CACHE_MAX_CHARS)
				break;
			dropEntry(oldest);
		}
	}

	function failWorker() {
		workerFailed = true;
		worker?.terminate();
		worker = null;
		for (const id of [...inFlight.keys()]) settle(id, null);
		for (const id of [...tokenFlight.keys()]) settleTokens(id, null);
	}

	function activeWorker() {
		if (workerFailed) return null;
		if (worker) return worker;
		try {
			const spawned = spawn({
				reply(message) {
					if (worker !== spawned) return;
					if ("tokens" in message) settleTokens(message.id, message.tokens);
					else settle(message.id, replyHtml(message.id, message.result));
				},
				fail() {
					if (worker === spawned) failWorker();
				},
			});
			worker = spawned;
		} catch {
			worker = null;
		}
		if (!worker) workerFailed = true;
		return worker;
	}

	function assemble(owner: string, { open, from, lines, tail }: HighlightLines) {
		const shown = rendered.get(owner) ?? [];
		if (from > shown.length) return null;
		shown.length = from;
		shown.push(...lines);
		rendered.set(owner, shown);
		return assembleHighlight(open, shown, tail);
	}

	function replyHtml(id: number, result: ChatHighlight) {
		if (!result) return null;
		if ("html" in result) return result.html;
		const request = inFlight.get(id);
		if (!request || slots.get(request.owner)?.inFlight !== id) return null;
		return assemble(request.owner, result.update);
	}

	function dispatch(key: string, slot: Slot, call: Call) {
		const id = nextId++;
		const request: InFlight = { ...call, owner: key };
		slot.inFlight = id;
		inFlight.set(id, request);
		const target = activeWorker();
		if (target)
			target.postMessage({ kind: "highlight", id, key, code: call.code, lang: call.lang });
		else settle(id, null);
	}

	function settle(id: number, html: string | null) {
		const request = inFlight.get(id);
		if (!request) return;
		inFlight.delete(id);
		if (html !== null) writeCache(request.code, request.lang, html, request.owner);
		request.resolve(html);
		const slot = slots.get(request.owner);
		if (!slot || slot.inFlight !== id) return;
		slot.inFlight = null;
		const next = slot.waiting;
		slot.waiting = null;
		if (!next) {
			slots.delete(request.owner);
			return;
		}
		const hit = readCache(cacheKey(next.code, next.lang));
		if (hit !== null) {
			next.resolve(hit);
			slots.delete(request.owner);
			return;
		}
		dispatch(request.owner, slot, next);
	}

	function cachedHighlight(code: string, lang: string) {
		const canonical = chatLanguageId(lang);
		return canonical ? readCache(cacheKey(code, canonical)) : null;
	}

	function highlightCode(code: string, lang: string, key: string) {
		const canonical = chatLanguageId(lang);
		if (!canonical) return Promise.resolve(null);
		const slot = slots.get(key);
		const hit = readCache(cacheKey(code, canonical));
		if (hit !== null) {
			slot?.waiting?.resolve(null);
			if (slot) slot.waiting = null;
			return Promise.resolve(hit);
		}
		return new Promise<string | null>((resolve) => {
			const call: Call = { code, lang: canonical, resolve };
			if (slot) {
				slot.waiting?.resolve(null);
				slot.waiting = call;
				return;
			}
			const fresh: Slot = { inFlight: null, waiting: null };
			slots.set(key, fresh);
			dispatch(key, fresh, call);
		});
	}

	function safeTokens(code: string, tokens: CodeTokens): CodeTokens {
		if (!tokens) return null;
		let end = 0;
		for (const [from, to, name] of tokens) {
			const valid =
				Number.isInteger(from) &&
				Number.isInteger(to) &&
				from >= end &&
				to > from &&
				to <= code.length &&
				TOKEN_NAME.test(name);
			if (!valid) return null;
			end = to;
		}
		return tokens;
	}

	function sendTokens(key: string, call: TokenCall) {
		const id = nextId++;
		tokenSlots.set(key, { inFlight: id, waiting: null });
		tokenFlight.set(id, { key, call });
		const target = activeWorker();
		if (target) target.postMessage({ kind: "tokens", id, code: call.code, lang: call.lang });
		else settleTokens(id, null);
	}

	function settleTokens(id: number, tokens: CodeTokens) {
		const flight = tokenFlight.get(id);
		if (!flight) return;
		tokenFlight.delete(id);
		flight.call.resolve(safeTokens(flight.call.code, tokens));
		const slot = tokenSlots.get(flight.key);
		if (slot?.inFlight !== id) return;
		tokenSlots.delete(flight.key);
		if (slot.waiting) sendTokens(flight.key, slot.waiting);
	}

	function highlightTokens(code: string, lang: string, key: string): Promise<CodeTokens> {
		const canonical = chatLanguageId(lang);
		if (!canonical || code.length > CODE_TOKEN_MAX_CHARS) return Promise.resolve(null);
		return new Promise((resolve) => {
			const call: TokenCall = { code, lang: canonical, resolve };
			const slot = tokenSlots.get(key);
			if (!slot) {
				sendTokens(key, call);
				return;
			}
			slot.waiting?.resolve(null);
			slot.waiting = call;
		});
	}

	function release(key: string) {
		rendered.delete(key);
		slots.get(key)?.waiting?.resolve(null);
		slots.delete(key);
		const tokenSlot = tokenSlots.get(key);
		tokenSlot?.waiting?.resolve(null);
		tokenSlots.delete(key);
		worker?.postMessage({ kind: "release", key });
	}

	return { highlightCode, highlightTokens, cachedHighlight, release };
}

function spawnHighlighterWorker(events: HighlightWorkerEvents) {
	if (typeof Worker === "undefined") return null;
	const worker = new Worker(new URL("./highlighter.worker.ts", import.meta.url), {
		type: "module",
	});
	worker.addEventListener("message", (event: MessageEvent<HighlightReply>) =>
		events.reply(event.data),
	);
	worker.addEventListener("error", () => events.fail());
	worker.addEventListener("messageerror", () => events.fail());
	return worker;
}

const client = createHighlightClient({ spawn: spawnHighlighterWorker });

export function highlightCode(code: string, lang: string, key: string) {
	return client.highlightCode(code, lang, key);
}

export function cachedHighlight(code: string, lang: string) {
	return client.cachedHighlight(code, lang);
}

export function highlightTokens(code: string, lang: string, key: string) {
	return client.highlightTokens(code, lang, key);
}

export function releaseHighlight(key: string) {
	client.release(key);
}

export interface ShownHighlight {
	seq: number;
	code: string;
	lang: string;
	html: string;
}

export function newerHighlight(shown: ShownHighlight | null, next: ShownHighlight) {
	return shown && shown.seq > next.seq ? shown : next;
}

export function staleHighlight(code: string, lang: string, latest: ShownHighlight | null) {
	if (!latest || latest.lang !== lang || !code.startsWith(latest.code)) return null;
	const tail = code.slice(latest.code.length);
	if (!tail) return latest.html;
	if (!latest.html.endsWith(HIGHLIGHT_PRE_END)) return null;
	return latest.html.slice(0, -HIGHLIGHT_PRE_END.length) + escapeHtml(tail) + HIGHLIGHT_PRE_END;
}

let highlightSeq = 0;
function nextHighlightSeq() {
	highlightSeq += 1;
	return highlightSeq;
}

function subscribeNever() {
	return () => {};
}

export function useHighlightedCode(code: string, lang: string) {
	const key = useId();
	const cached = useSyncExternalStore(
		subscribeNever,
		() => cachedHighlight(code, lang),
		() => null,
	);
	const [latest, setLatest] = useState<ShownHighlight | null>(null);

	useEffect(() => {
		const seq = nextHighlightSeq();
		void highlightCode(code, lang, key).then((html) => {
			if (html !== null) setLatest((shown) => newerHighlight(shown, { seq, code, lang, html }));
		});
	}, [code, lang, key]);

	useEffect(() => () => releaseHighlight(key), [key]);

	return cached ?? staleHighlight(code, lang, latest);
}
