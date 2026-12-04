import {
	REPEAT_HINT_PROTOCOL_VERSION,
	REPEAT_MAX_TEXT_LENGTH,
	type RepeatHintAction,
	type RepeatMatch,
	type RepeatPick,
	type WsParams,
	type WsResult,
} from "@thinkrail/contracts";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useAppStore } from "@/store";
import { getTransport } from "@/transport";
import type { RepeatHintView } from "./RepeatHint";

export const REPEAT_CHECK_DELAY_MS = 500;
export const REPEAT_INDEXING_RETRY_MS = 1_000;
const REPEAT_INDEXING_RETRIES = 20;
const PRECHECK_WORDS = 6;

export interface RepeatHintLocation {
	sessionId?: string;
	workspaceId?: string;
	projectId?: string;
	/** The base a pre-session save is checked against (New Workspace's selected branch). */
	baseRef?: string;
}

export interface SentPrompt {
	text: string;
	seq: number;
}

interface Shown {
	match: RepeatMatch;
	text: string;
	sent: boolean;
}

const normalized = (text: string) => text.trim().replace(/\s+/g, " ");

/** A cheap local filter so most drafts never reach the host; the host's rule decides. */
export function mayRepeat(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed || trimmed.startsWith("/") || trimmed.length > REPEAT_MAX_TEXT_LENGTH) return false;
	const prose = trimmed.replace(/\S*[/\\]\S*/g, " ");
	let words = 0;
	for (const run of prose.match(/\p{L}{2,}/gu) ?? []) {
		if (!UNSPACED.test(run)) words += 1;
		else for (const part of segmenter.segment(run)) if (part.isWordLike) words += 1;
	}
	return words >= PRECHECK_WORDS;
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const shownOnce = new Set<string>();
const dismissedBy = new Map<string, Set<string>>();

/** The hook's two host calls, injectable so its lifecycle is testable without a socket. */
export interface RepeatHintWire {
	check: (params: WsParams<"history.repeat">) => Promise<WsResult<"history.repeat">>;
	report: (action: RepeatHintAction, fingerprint?: string) => void;
}

const WIRE: RepeatHintWire = {
	check: (params) => getTransport().request("history.repeat", params),
	report: (action, fingerprint) =>
		void getTransport()
			.request("repeatHint.report", { action, ...(fingerprint ? { fingerprint } : {}) })
			.catch(() => {}),
};

const keepSent = (previous: Shown | null) => (previous?.sent ? previous : null);

export function useRepeatHintEnabled(): boolean {
	return useAppStore(
		(s) =>
			s.repeatHints &&
			s.protocolVersion !== null &&
			s.protocolVersion >= REPEAT_HINT_PROTOCOL_VERSION,
	);
}

export interface RepeatHintState {
	view: RepeatHintView | null;
	match: RepeatMatch | null;
	/** The text `match` was computed for; the draft may have moved on since. */
	matchText: string | null;
	sent: boolean;
	dismiss: () => void;
	never: () => void;
	saved: (action: RepeatPick, message: string) => void;
}

/**
 * The repeat hint's lifecycle for one composer: a host check after each pause in typing, a match that
 * outlives the send of its own text, and the per-chat dismissals.
 */
export function useRepeatHint({
	enabled,
	draft,
	location,
	lastSent,
	wire = WIRE,
}: {
	enabled: boolean;
	draft: string;
	location: RepeatHintLocation;
	lastSent: SentPrompt | null;
	wire?: RepeatHintWire;
}): RepeatHintState {
	const { sessionId, workspaceId, projectId } = location;
	const key = sessionId ?? workspaceId ?? projectId ?? "";
	const [shown, setShown] = useState<Shown | null>(null);
	const [savedMessage, setSavedMessage] = useState<string | null>(null);
	const seq = useRef(0);

	const sentRequest = useRef(0);
	const checkSent = useEffectEvent((text: string) => {
		const request = ++sentRequest.current;
		setSavedMessage(null);
		setShown((previous) =>
			previous && normalized(previous.text) === normalized(text)
				? { ...previous, sent: true }
				: null,
		);
		if (!enabled || !mayRepeat(text)) return;
		const check = (retries: number) => {
			wire
				.check({
					text,
					...(sessionId ? { sessionId } : {}),
					...(workspaceId ? { workspaceId } : projectId ? { projectId } : {}),
				})
				.then(({ match, indexing }) => {
					if (request !== sentRequest.current) return;
					if (!match) {
						if (indexing && retries > 0)
							setTimeout(() => {
								if (request === sentRequest.current) check(retries - 1);
							}, REPEAT_INDEXING_RETRY_MS);
						return;
					}
					if (dismissedBy.get(key)?.has(match.fingerprint)) return;
					setShown((previous) =>
						previous && !previous.sent ? previous : { match, text, sent: true },
					);
				})
				.catch(() => {});
		};
		check(REPEAT_INDEXING_RETRIES);
	});
	useEffect(
		() => () => {
			sentRequest.current += 1;
		},
		[key],
	);

	// Must run before the draft effect: a send clears the draft in the same render.
	const sentSeq = lastSent?.seq;
	const sentText = lastSent?.text;
	useEffect(() => {
		if (sentSeq !== undefined && sentText !== undefined) checkSent(sentText);
	}, [sentSeq]);

	useEffect(() => {
		const request = ++seq.current;
		if (!enabled) {
			sentRequest.current += 1;
			setShown(null);
			setSavedMessage(null);
			return;
		}
		if (!mayRepeat(draft)) {
			setShown(keepSent);
			return;
		}
		let timer: ReturnType<typeof setTimeout>;
		const check = (retries: number) => {
			wire
				.check({
					text: draft,
					...(sessionId ? { sessionId } : {}),
					...(workspaceId ? { workspaceId } : projectId ? { projectId } : {}),
				})
				.then(({ match, indexing }) => {
					if (request !== seq.current) return;
					if (match && !dismissedBy.get(key)?.has(match.fingerprint)) {
						setShown({ match, text: draft, sent: false });
						setSavedMessage(null);
						return;
					}
					setShown(keepSent);
					if (indexing && retries > 0)
						timer = setTimeout(() => check(retries - 1), REPEAT_INDEXING_RETRY_MS);
				})
				.catch(() => {});
		};
		timer = setTimeout(() => check(REPEAT_INDEXING_RETRIES), REPEAT_CHECK_DELAY_MS);
		return () => clearTimeout(timer);
	}, [enabled, draft, sessionId, workspaceId, projectId, key, wire]);

	const fingerprint = shown?.match.fingerprint;
	useEffect(() => {
		if (!fingerprint) return;
		const id = `${key}:${fingerprint}`;
		if (shownOnce.has(id)) return;
		shownOnce.add(id);
		wire.report("shown");
	}, [key, fingerprint, wire]);

	const forget = useCallback(() => {
		if (!fingerprint) return;
		const set = dismissedBy.get(key) ?? new Set<string>();
		set.add(fingerprint);
		dismissedBy.set(key, set);
		setShown(null);
	}, [key, fingerprint]);

	const dismiss = useCallback(() => {
		setSavedMessage(null);
		if (!fingerprint) return;
		wire.report("dismissed");
		forget();
	}, [fingerprint, forget, wire]);

	const never = useCallback(() => {
		wire.report("never", fingerprint);
		forget();
	}, [fingerprint, forget, wire]);

	const saved = useCallback(
		(action: RepeatPick, message: string) => {
			wire.report(action, fingerprint);
			forget();
			setSavedMessage(message);
		},
		[fingerprint, forget, wire],
	);

	const view: RepeatHintView | null = !enabled
		? null
		: savedMessage !== null
			? { kind: "saved", message: savedMessage }
			: shown
				? { kind: "match", match: shown.match, sent: shown.sent }
				: null;
	return {
		view,
		match: shown?.match ?? null,
		matchText: shown?.text ?? null,
		sent: shown?.sent ?? false,
		dismiss,
		never,
		saved,
	};
}
