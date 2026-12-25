import { join } from "node:path";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import { logger } from "../log";

const log = logger("people");

const APPROVALS_FILE = "guest-approvals.json";
const VERSION = 1;
const MAX_APPROVALS = 4096;

interface Approval {
	readonly sessionId: string;
	readonly personId: string;
	readonly at: number;
}

const keyOf = (sessionId: string, personId: string): string => `${sessionId}\n${personId}`;

const heldBy =
	(personId: string, chatId?: string) =>
	(approval: Approval): boolean =>
		approval.personId === personId && (chatId === undefined || approval.sessionId === chatId);

function isApproval(value: unknown): value is Approval {
	if (typeof value !== "object" || value === null) return false;
	const { sessionId, personId, at } = value as Record<string, unknown>;
	return typeof sessionId === "string" && typeof personId === "string" && typeof at === "number";
}

/** The owner's "Allow for this guest in this chat" answers, keyed by chat and person (`<dir>/guest-approvals.json`, 0600), so a restart keeps them. */
export class GuestApprovals {
	readonly #path: string;
	readonly #now: () => number;
	#byKey: Map<string, Approval> | null = null;
	#unsaved = false;
	/** What was forgotten while the file could not be read; the first read that works leaves it out. */
	#forgotten: ((approval: Approval) => boolean)[] = [];

	constructor(dir: string, now: () => number = Date.now) {
		this.#path = join(dir, APPROVALS_FILE);
		this.#now = now;
	}

	#approvals(): Map<string, Approval> {
		if (this.#byKey) return this.#byKey;
		const text = readSecretFile(this.#path) ?? "null";
		let stored: unknown;
		try {
			stored = JSON.parse(text);
		} catch {
			stored = null;
		}
		const approvals =
			typeof stored === "object" &&
			stored !== null &&
			Array.isArray((stored as { approvals?: unknown }).approvals)
				? ((stored as { approvals: unknown[] }).approvals.filter(isApproval) as Approval[])
				: [];
		const kept = approvals.filter((approval) => !this.#forgotten.some((gone) => gone(approval)));
		this.#unsaved = kept.length < approvals.length;
		this.#forgotten = [];
		this.#byKey = new Map(
			kept.map((approval) => [keyOf(approval.sessionId, approval.personId), approval]),
		);
		return this.#byKey;
	}

	#save(byKey: Map<string, Approval>): void {
		const approvals = [...byKey.values()];
		writeSecretFile(this.#path, `${JSON.stringify({ version: VERSION, approvals }, null, "\t")}\n`);
		this.#byKey = byKey;
		this.#unsaved = false;
	}

	has(sessionId: string, personId: string): boolean {
		return this.#approvals().has(keyOf(sessionId, personId));
	}

	allow(sessionId: string, personId: string): void {
		const approvals = new Map(this.#approvals());
		const key = keyOf(sessionId, personId);
		approvals.delete(key);
		approvals.set(key, { sessionId, personId, at: this.#now() });
		while (approvals.size > MAX_APPROVALS) {
			const oldest = approvals.keys().next().value;
			if (oldest === undefined) break;
			approvals.delete(oldest);
		}
		this.#save(approvals);
	}

	/** What stays without the matching approvals, or null when the file already says so. */
	#without(matches: (approval: Approval) => boolean): Map<string, Approval> | null {
		const approvals = this.#approvals();
		const kept = new Map([...approvals].filter(([, approval]) => !matches(approval)));
		return this.#unsaved || kept.size < approvals.size ? kept : null;
	}

	/** Never throws: the chat or grant is already gone, so a failed save waits for the next change. */
	#forgetWhere(matches: (approval: Approval) => boolean): void {
		let kept: Map<string, Approval> | null = null;
		try {
			kept = this.#without(matches);
			if (kept) this.#save(kept);
		} catch (error) {
			if (kept) {
				this.#byKey = kept;
				this.#unsaved = true;
			} else this.#forgotten.push(matches);
			log.warn("forgotten guest approvals were not saved; the next change saves them", error);
		}
	}

	/** The chat was deleted. */
	forgetSession(sessionId: string): void {
		this.#forgetWhere((approval) => approval.sessionId === sessionId);
	}

	/** A grant of the person's ended: on one chat, that chat's approval (`chatId`); on anything wider, all of theirs. */
	forgetPerson(personId: string, chatId?: string): void {
		this.#forgetWhere(heldBy(personId, chatId));
	}

	/** As `forgetPerson`, before a grant starts anew: throws, forgetting nothing, when it cannot be saved. */
	resetPerson(personId: string, chatId?: string): void {
		const kept = this.#without(heldBy(personId, chatId));
		if (kept) this.#save(kept);
	}
}
