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
	type PersistedScheduledSend,
	rememberScheduleDeletion,
	type ScheduleDeletion,
	type ScheduleTransaction,
	withScheduleStore,
} from "../persistence";

const log = logger("scheduled-sends");

/** A send whose time passed this long before the host started is held as `missed`, not sent. */
export const MISSED_AFTER_MS = 2 * 60 * 1000;
/** How far in the past a new `sendAt` may be: a client clock or a slow round trip, not a backdated send. */
export const PAST_TOLERANCE_MS = 60 * 1000;
/** The longest sleep before the wall clock is read again: a timer does not notice a changed clock. */
const RECHECK_MS = 30 * 1000;

/** `stopped`: delivery closed before the message reached its chat, so the record stays for the next start. */
export type DeliveryOutcome = "sent" | "gone" | "stopped" | "retry";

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
	operationId?: string;
	sessionId: string;
	workspaceId: string;
	text: string;
	images?: readonly ImageContent[];
	sendAt: number;
}

interface Scheduler {
	host: ScheduledSendsHost;
	now: () => number;
	loaded: boolean;
	pending: ScheduleDeletion[];
	startedAt: number;
	records: PersistedScheduledSend[];
	sending: Set<string>;
	chains: Map<string, Promise<void>>;
	timer: ReturnType<typeof setTimeout> | undefined;
}

let scheduler: Scheduler | null = null;

const activeClaims = new Set<string>();

function claimed(record: PersistedScheduledSend): boolean {
	if (!record.claim) return false;
	if (record.claim === process.pid) return activeClaims.has(record.id);
	try {
		process.kill(record.claim, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

function matches(record: PersistedScheduledSend, deletion: ScheduleDeletion) {
	return "sessionId" in deletion
		? record.sessionId === deletion.sessionId
		: record.workspaceId === deletion.workspaceId;
}

function transaction<T>(state: Scheduler, change: (store: ScheduleTransaction) => T): T {
	const previous = state.records;
	let next = previous;
	const apply = (store: ScheduleTransaction) => {
		store.records = store.records
			.filter((r) => !state.pending.some((d) => matches(r, d)))
			.map((record) => {
				if (record.claim && !claimed(record)) {
					const { claim, ...held } = record;
					return { ...held, failure: "failed" as const };
				}
				if (
					record.failure ||
					record.claim ||
					record.editing ||
					record.retryAt ||
					record.sendAt >= state.startedAt - MISSED_AFTER_MS
				)
					return record;
				return { ...record, failure: "missed" as const };
			});
		const result = change(store);
		next = store.records;
		return result;
	};
	let result: T;
	if (state.host.load) {
		const initial = state.loaded ? previous : state.host.load();
		result = apply({ records: initial, images: (r) => r.images, retired: () => false });
		if (initial.length !== next.length || initial.some((r, i) => next[i] !== r))
			state.host.save?.(next);
	} else result = withScheduleStore(apply);
	state.pending = [];
	state.loaded = true;
	state.records = next;
	return result;
}

function refresh(state: Scheduler): boolean {
	const previous = state.records;
	try {
		transaction(state, () => {});
	} catch (error) {
		log.warn("scheduled sends could not be read", error);
		state.loaded = false;
		arm(state);
		return false;
	}
	const chats = new Map([...previous, ...state.records].map((r) => [r.sessionId, r.workspaceId]));
	for (const [id, workspace] of chats) {
		const project = (records: PersistedScheduledSend[]) =>
			records.filter((r) => r.sessionId === id).map((r) => toWire(state, r));
		if (JSON.stringify(project(previous)) !== JSON.stringify(project(state.records)))
			notify(state, id, workspace);
	}
	return true;
}

function active(): Scheduler {
	if (!scheduler) throw new Error("Scheduled sends are not running.");
	if (!scheduler.loaded && !refresh(scheduler))
		throw new Error("Scheduled sends could not be read.");
	return scheduler;
}

function toWire(state: Scheduler, record: PersistedScheduledSend): ScheduledSend {
	const imageCount = record.imageCount ?? record.images?.length ?? 0;
	return {
		id: record.id,
		sessionId: record.sessionId,
		text: record.text,
		sendAt: record.sendAt,
		createdAt: record.createdAt,
		...(imageCount > 0 ? { imageCount } : {}),
		...(record.editing ? { editing: true } : {}),
		...(record.failure ? { failure: record.failure } : {}),
		...(record.claim || state.sending.has(record.id) ? { sending: true as const } : {}),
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

function dueAt(r: PersistedScheduledSend) {
	return r.retryAt ?? r.sendAt;
}
function eligible(state: Scheduler, r: PersistedScheduledSend) {
	return (
		!r.claim &&
		!r.editing &&
		!r.failure &&
		!state.sending.has(r.id) &&
		!state.records.some((other) => other.sessionId === r.sessionId && other.claim)
	);
}
function arm(state: Scheduler): void {
	if (scheduler !== state) return;
	if (state.timer !== undefined) clearTimeout(state.timer);
	let delay = RECHECK_MS;
	if (state.loaded)
		for (const r of state.records)
			if (eligible(state, r)) delay = Math.min(delay, Math.max(0, dueAt(r) - state.now()));
	state.timer = setTimeout(() => fireDue(state), delay);
	state.timer.unref?.();
}
function fireDue(state: Scheduler): void {
	if (scheduler !== state || !refresh(state)) return;
	const due = state.records
		.filter((r) => eligible(state, r) && dueAt(r) <= state.now())
		.sort((a, b) => a.sendAt - b.sendAt || a.createdAt - b.createdAt);
	for (const r of due) void enqueueDelivery(state, r);
	arm(state);
}

/** One chat's sends go out one after another, in `sendAt` order; different chats do not wait on each other. */
function enqueueDelivery(
	state: Scheduler,
	record: PersistedScheduledSend,
	manual = false,
): Promise<void> {
	state.sending.add(record.id);
	notify(state, record.sessionId, record.workspaceId);
	const previous = state.chains.get(record.sessionId) ?? Promise.resolve();
	// Yield between large image payloads so the host can service other requests.
	const delivery = previous.then(async () => {
		if (record.imageCount || record.images?.length)
			await new Promise<void>((resolve) => setImmediate(resolve));
		await deliver(state, record.id, manual);
	});
	state.chains.set(record.sessionId, delivery);
	void delivery.finally(() => {
		if (state.chains.get(record.sessionId) === delivery) state.chains.delete(record.sessionId);
	});
	return delivery;
}

async function deliver(state: Scheduler, id: string, manual: boolean): Promise<void> {
	const isOpen = () => scheduler === state;
	const prior = state.records.find((r) => r.id === id);
	if (!prior || !isOpen()) {
		state.sending.delete(id);
		return;
	}
	try {
		const record = transaction(state, (store) => {
			const r = store.records.find((item) => item.id === id);
			if (!r || r.claim || (!manual && (r.failure || r.editing || dueAt(r) > state.now()))) return;
			if (store.records.some((other) => other.sessionId === r.sessionId && other.claim)) return;
			const images = store.images(r);
			store.records = store.records.map((item) =>
				item === r ? { ...r, claim: process.pid } : item,
			);
			return { ...r, ...(images ? { images } : {}) };
		});
		if (!record) return;
		activeClaims.add(id);
		let outcome: DeliveryOutcome | "failed";
		try {
			outcome = await state.host.deliver(record, isOpen);
		} catch (error) {
			log.warn("a scheduled send was refused", error);
			outcome = "failed";
		}
		transaction(state, (store) => {
			store.records = store.records.flatMap((r) => {
				if (r.id !== id || r.claim !== process.pid) return [r];
				if (outcome === "sent" || outcome === "gone") return [];
				const { claim, ...rest } = r;
				if (outcome === "stopped") return [rest];
				if (outcome === "retry") return [{ ...rest, retryAt: state.now() + RECHECK_MS }];
				return [{ ...rest, failure: "failed" as const }];
			});
		});
	} catch (error) {
		state.loaded = false;
		log.warn("scheduled delivery could not be committed", error);
	} finally {
		activeClaims.delete(id);
		state.sending.delete(id);
		if (isOpen()) {
			notify(state, prior.sessionId, prior.workspaceId);
			arm(state);
		}
	}
}

export function startScheduledSends(host: ScheduledSendsHost): void {
	void stopScheduledSends();
	const now = host.now ?? Date.now;
	const state: Scheduler = {
		host,
		now,
		pending: [],
		loaded: false,
		startedAt: now(),
		records: [],
		sending: new Set(),
		chains: new Map(),
		timer: undefined,
	};
	scheduler = state;
	refresh(state);
	arm(state);
}

export async function stopScheduledSends(): Promise<void> {
	if (!scheduler) return;
	if (scheduler.timer !== undefined) clearTimeout(scheduler.timer);
	const chains = [...scheduler.chains.values()];
	scheduler = null;
	await Promise.allSettled(chains);
}

export function scheduleSend(input: ScheduleInput): ScheduledSend {
	const state = active();
	const now = state.now();
	const record = transaction(state, (store) => {
		const existing = input.operationId && store.records.find((r) => r.id === input.operationId);
		if (existing && existing.sessionId !== input.sessionId)
			throw new CodedError("SCHEDULE_INVALID", "Schedule ID already in use.");
		if (existing) return existing;
		if (input.operationId && store.retired(input.operationId))
			throw new CodedError("SCHEDULE_RETIRED", "This request already completed.");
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
		if (
			store.records.filter((r) => r.sessionId === input.sessionId).length >= SCHEDULED_SEND_LIMIT
		) {
			throw new CodedError("SCHEDULE_LIMIT", "This chat already has the most scheduled messages.");
		}
		const record: PersistedScheduledSend = {
			id: input.operationId ?? randomUUID(),
			sessionId: input.sessionId,
			workspaceId: input.workspaceId,
			text: input.text,
			...(images ? { images } : {}),
			sendAt: Math.round(input.sendAt),
			createdAt: now,
		};
		store.records = [...store.records, record];
		return record;
	});
	notify(state, record.sessionId, record.workspaceId);
	arm(state);
	return toWire(state, record);
}

export function listScheduledSends(sessionId: string): ScheduledSend[] {
	const state = scheduler;
	if (!state) return [];
	return sessionRecords(state, sessionId).map((record) => toWire(state, record));
}

export function unscheduleSend(
	sessionId: string,
	id: string,
	editBudget?: number,
): { removed: QueuedMessageContent | null } {
	const state = active();
	const result = transaction(state, (store) => {
		const record = store.records.find((r) => r.id === id && r.sessionId === sessionId);
		if (!record || record.claim || state.sending.has(id)) return null;
		const images = store.images(record);
		if (editBudget !== undefined) {
			if ((images ?? []).reduce((sum, i) => sum + i.data.length, 0) > editBudget)
				throw new CodedError("SCHEDULE_IMAGES", "The images exceed the composer limit.");
			store.records = store.records.map((r) => (r === record ? { ...record, editing: true } : r));
		} else store.records = store.records.filter((r) => r !== record);
		return {
			workspaceId: record.workspaceId,
			content: { text: record.text, ...(images ? { images } : {}) },
		};
	});
	if (result) notify(state, sessionId, result.workspaceId);
	arm(state);
	return { removed: result?.content ?? null };
}

export async function sendScheduledNow(sessionId: string, id: string): Promise<void> {
	const state = active();
	if (!refresh(state)) throw new Error("Scheduled sends could not be read.");
	const r = state.records.find((r) => r.id === id && r.sessionId === sessionId);
	if (r && !r.claim && !state.sending.has(id)) await enqueueDelivery(state, r, true);
}
export function forgetScheduledSends(sessionId: string): void {
	forget({ sessionId });
}
export function forgetWorkspaceScheduledSends(workspaceId: string): void {
	forget({ workspaceId });
}
function forget(deletion: ScheduleDeletion) {
	const state = scheduler;
	if (!state) return;
	if (!state.host.load) {
		try {
			rememberScheduleDeletion(deletion);
		} catch (error) {
			log.warn("scheduled deletion could not be recorded", error);
		}
	}
	state.pending.push(deletion);
	refresh(state);
	arm(state);
}
