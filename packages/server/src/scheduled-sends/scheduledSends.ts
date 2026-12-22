import { randomUUID } from "node:crypto";
import {
	type ImageContent,
	type QueuedMessageContent,
	SCHEDULED_SEND_LIMIT,
	SCHEDULED_SEND_MAX_AHEAD_MS,
	type ScheduledSend,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import {
	loadScheduledSends,
	type PersistedScheduledSend,
	saveScheduledSends,
} from "../persistence";

const log = logger("scheduled-sends");

/** A send whose time passed this long before the host started is held as `missed`, not sent. */
export const MISSED_AFTER_MS = 2 * 60 * 1000;
/** How far in the past a new `sendAt` may be: a client clock or a slow round trip, not a backdated send. */
export const PAST_TOLERANCE_MS = 60 * 1000;
/** The longest sleep before the wall clock is read again: a timer does not notice a changed clock. */
const RECHECK_MS = 30 * 1000;

/** `stopped`: delivery closed before the message reached its chat, so the record stays for the next start. */
export type DeliveryOutcome = "sent" | "gone" | "stopped";

export interface ScheduledSendsHost {
	/**
	 * Hands the message to its chat; `gone` when the chat or its workspace no longer exists. Throws when
	 * refused. Must check `isOpen` after its own async work, right before the message is handed over.
	 */
	deliver: (send: PersistedScheduledSend, isOpen: () => boolean) => Promise<DeliveryOutcome>;
	/** One chat's complete list changed; `host` pushes it on `session.scheduled`. */
	notify: (workspaceId: string, sessionId: string, scheduled: ScheduledSend[]) => void;
	now?: () => number;
	/** Throws while the store is unavailable; the load is then tried again. */
	load?: () => PersistedScheduledSend[];
	save?: (scheduled: readonly PersistedScheduledSend[]) => void;
}

export interface ScheduleInput {
	sessionId: string;
	workspaceId: string;
	text: string;
	images?: readonly ImageContent[];
	sendAt: number;
}

interface Scheduler {
	host: ScheduledSendsHost;
	now: () => number;
	load: () => PersistedScheduledSend[];
	save: (scheduled: readonly PersistedScheduledSend[]) => void;
	/** False until the stored records were read: no change may be saved before that. */
	loaded: boolean;
	loadFailed: boolean;
	startedAt: number;
	records: PersistedScheduledSend[];
	sending: Set<string>;
	chains: Map<string, Promise<void>>;
	timer: ReturnType<typeof setTimeout> | undefined;
}

let scheduler: Scheduler | null = null;

function active(): Scheduler {
	if (!scheduler) throw new Error("Scheduled sends are not running.");
	if (!hydrate(scheduler)) throw new Error("Scheduled sends could not be read.");
	return scheduler;
}

function hydrate(state: Scheduler): boolean {
	if (state.loaded) return true;
	let stored: PersistedScheduledSend[];
	try {
		stored = state.load();
	} catch (error) {
		log.warn("scheduled sends could not be read", error);
		state.loadFailed = true;
		return false;
	}
	let missed = false;
	state.records = stored.map((record) => {
		if (record.failure || record.sendAt >= state.startedAt - MISSED_AFTER_MS) return record;
		missed = true;
		return { ...record, failure: "missed" as const };
	});
	state.loaded = true;
	if (missed) persistQuietly(state);
	if (state.loadFailed) {
		// Clients got empty lists meanwhile, whichever request or timer recovered the store.
		const chats = new Map(state.records.map((record) => [record.sessionId, record.workspaceId]));
		for (const [sessionId, workspaceId] of chats) notify(state, sessionId, workspaceId);
	}
	return true;
}

function toWire(state: Scheduler, record: PersistedScheduledSend): ScheduledSend {
	const imageCount = record.images?.length ?? 0;
	return {
		id: record.id,
		sessionId: record.sessionId,
		text: record.text,
		sendAt: record.sendAt,
		createdAt: record.createdAt,
		...(imageCount > 0 ? { imageCount } : {}),
		...(record.failure ? { failure: record.failure } : {}),
		...(state.sending.has(record.id) ? { sending: true as const } : {}),
	};
}

function sessionRecords(state: Scheduler, sessionId: string): PersistedScheduledSend[] {
	return state.records
		.filter((record) => record.sessionId === sessionId)
		.sort((a, b) => a.sendAt - b.sendAt || a.createdAt - b.createdAt);
}

function notify(state: Scheduler, sessionId: string, workspaceId: string): void {
	state.host.notify(
		workspaceId,
		sessionId,
		sessionRecords(state, sessionId).map((record) => toWire(state, record)),
	);
}

function persist(state: Scheduler): void {
	state.save(state.records);
}

function persistQuietly(state: Scheduler): void {
	try {
		persist(state);
	} catch (error) {
		log.warn("scheduled sends could not be saved", error);
	}
}

function arm(state: Scheduler): void {
	if (state.timer !== undefined) clearTimeout(state.timer);
	state.timer = undefined;
	if (!state.loaded) {
		state.timer = setTimeout(() => retryLoad(state), RECHECK_MS);
		state.timer.unref?.();
		return;
	}
	let next: number | undefined;
	for (const record of state.records) {
		if (record.failure || state.sending.has(record.id)) continue;
		if (next === undefined || record.sendAt < next) next = record.sendAt;
	}
	if (next === undefined) return;
	const delay = Math.min(Math.max(next - state.now(), 0), RECHECK_MS);
	state.timer = setTimeout(() => fireDue(state), delay);
	state.timer.unref?.();
}

function retryLoad(state: Scheduler): void {
	if (scheduler !== state) return;
	hydrate(state);
	arm(state);
}

function fireDue(state: Scheduler): void {
	if (scheduler !== state) return;
	state.timer = undefined;
	const now = state.now();
	const due = state.records
		.filter((record) => !record.failure && !state.sending.has(record.id) && record.sendAt <= now)
		.sort((a, b) => a.sendAt - b.sendAt || a.createdAt - b.createdAt);
	for (const record of due) void enqueueDelivery(state, record);
	arm(state);
}

/** One chat's sends go out one after another, in `sendAt` order; different chats do not wait on each other. */
function enqueueDelivery(state: Scheduler, record: PersistedScheduledSend): Promise<void> {
	state.sending.add(record.id);
	notify(state, record.sessionId, record.workspaceId);
	const previous = state.chains.get(record.sessionId) ?? Promise.resolve();
	const delivery = previous.then(() => deliver(state, record.id));
	state.chains.set(record.sessionId, delivery);
	void delivery.finally(() => {
		if (state.chains.get(record.sessionId) === delivery) state.chains.delete(record.sessionId);
	});
	return delivery;
}

async function deliver(state: Scheduler, id: string): Promise<void> {
	const record = state.records.find((candidate) => candidate.id === id);
	const isOpen = () => scheduler === state;
	if (!record || !isOpen()) {
		state.sending.delete(id);
		return;
	}
	let outcome: DeliveryOutcome | "failed";
	try {
		outcome = await state.host.deliver(record, isOpen);
	} catch (error) {
		log.warn("a scheduled send was refused", error);
		outcome = "failed";
	}
	state.sending.delete(id);
	if (!isOpen()) {
		// A message its chat took must not go out again after the restart.
		if (scheduler === null && (outcome === "sent" || outcome === "gone")) {
			state.records = state.records.filter((candidate) => candidate.id !== id);
			persistQuietly(state);
		}
		return;
	}
	if (outcome === "failed") {
		state.records = state.records.map((candidate) =>
			candidate.id === id ? { ...candidate, failure: "failed" } : candidate,
		);
	} else {
		state.records = state.records.filter((candidate) => candidate.id !== id);
	}
	persistQuietly(state);
	notify(state, record.sessionId, record.workspaceId);
	arm(state);
}

export function startScheduledSends(host: ScheduledSendsHost): void {
	stopScheduledSends();
	const now = host.now ?? Date.now;
	const state: Scheduler = {
		host,
		now,
		load: host.load ?? loadScheduledSends,
		save: host.save ?? saveScheduledSends,
		loaded: false,
		loadFailed: false,
		startedAt: now(),
		records: [],
		sending: new Set(),
		chains: new Map(),
		timer: undefined,
	};
	scheduler = state;
	hydrate(state);
	arm(state);
}

export function stopScheduledSends(): void {
	if (!scheduler) return;
	if (scheduler.timer !== undefined) clearTimeout(scheduler.timer);
	scheduler = null;
}

export function scheduleSend(input: ScheduleInput): ScheduledSend {
	const state = active();
	const now = state.now();
	const images = input.images?.length ? [...input.images] : undefined;
	if (!input.text.trim() && !images) {
		throw new CodedError("SCHEDULE_INVALID", "A scheduled message needs text or an image.");
	}
	if (
		!Number.isFinite(input.sendAt) ||
		input.sendAt < now - PAST_TOLERANCE_MS ||
		input.sendAt > now + SCHEDULED_SEND_MAX_AHEAD_MS
	) {
		throw new CodedError("SCHEDULE_INVALID", "The scheduled time is out of range.");
	}
	if (sessionRecords(state, input.sessionId).length >= SCHEDULED_SEND_LIMIT) {
		throw new CodedError("SCHEDULE_LIMIT", "This chat already has the most scheduled messages.");
	}
	const record: PersistedScheduledSend = {
		id: randomUUID(),
		sessionId: input.sessionId,
		workspaceId: input.workspaceId,
		text: input.text,
		...(images ? { images } : {}),
		sendAt: Math.round(input.sendAt),
		createdAt: now,
	};
	const before = state.records;
	state.records = [...before, record];
	try {
		persist(state);
	} catch (error) {
		state.records = before;
		throw error;
	}
	notify(state, record.sessionId, record.workspaceId);
	arm(state);
	return toWire(state, record);
}

export function listScheduledSends(sessionId: string): ScheduledSend[] {
	const state = scheduler;
	if (!state) return [];
	return sessionRecords(state, sessionId).map((record) => toWire(state, record));
}

/** Takes a send back (Edit / Remove): `null` when it is gone or already on its way. */
export function unscheduleSend(
	sessionId: string,
	id: string,
): { removed: QueuedMessageContent | null } {
	const state = active();
	const record = state.records.find(
		(candidate) => candidate.id === id && candidate.sessionId === sessionId,
	);
	if (!record || state.sending.has(id)) return { removed: null };
	const before = state.records;
	state.records = before.filter((candidate) => candidate !== record);
	try {
		persist(state);
	} catch (error) {
		state.records = before;
		throw error;
	}
	notify(state, sessionId, record.workspaceId);
	arm(state);
	return {
		removed: { text: record.text, ...(record.images ? { images: record.images } : {}) },
	};
}

/** Sends a pending, missed or failed send right away; settles when the attempt does. */
export async function sendScheduledNow(sessionId: string, id: string): Promise<void> {
	const state = active();
	const record = state.records.find(
		(candidate) => candidate.id === id && candidate.sessionId === sessionId,
	);
	if (!record || state.sending.has(id)) return;
	const { failure: _failure, ...retried } = record;
	state.records = state.records.map((candidate) => (candidate === record ? retried : candidate));
	await enqueueDelivery(state, retried);
}

/** Drops a deleted chat's sends. */
export function forgetScheduledSends(sessionId: string): void {
	forgetMatching((record) => record.sessionId === sessionId);
}

/** Retire all records after workspace removal commits, including missed and failed sends. */
export function forgetWorkspaceScheduledSends(workspaceId: string): void {
	forgetMatching((record) => record.workspaceId === workspaceId);
}

function forgetMatching(matches: (record: PersistedScheduledSend) => boolean): void {
	const state = scheduler;
	if (!state) return;
	const removed = new Map<string, string>();
	const kept = state.records.filter((record) => {
		if (!matches(record)) return true;
		removed.set(record.sessionId, record.workspaceId);
		return false;
	});
	if (kept.length === state.records.length) return;
	state.records = kept;
	persistQuietly(state);
	arm(state);
	for (const [sessionId, workspaceId] of removed) notify(state, sessionId, workspaceId);
}
