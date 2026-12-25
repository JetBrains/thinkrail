import { join } from "node:path";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";

const APPROVALS_FILE = "guest-approvals.json";
const VERSION = 1;
const MAX_APPROVALS = 4096;

interface Approval {
	readonly sessionId: string;
	readonly personId: string;
	readonly at: number;
}

const keyOf = (sessionId: string, personId: string): string => `${sessionId}\n${personId}`;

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
		this.#byKey = new Map(
			approvals.map((approval) => [keyOf(approval.sessionId, approval.personId), approval]),
		);
		return this.#byKey;
	}

	#save(): void {
		const approvals = [...this.#approvals().values()];
		this.#byKey = null;
		writeSecretFile(this.#path, `${JSON.stringify({ version: VERSION, approvals }, null, "\t")}\n`);
	}

	has(sessionId: string, personId: string): boolean {
		return this.#approvals().has(keyOf(sessionId, personId));
	}

	allow(sessionId: string, personId: string): void {
		const approvals = this.#approvals();
		const key = keyOf(sessionId, personId);
		approvals.delete(key);
		approvals.set(key, { sessionId, personId, at: this.#now() });
		while (approvals.size > MAX_APPROVALS) {
			const oldest = approvals.keys().next().value;
			if (oldest === undefined) break;
			approvals.delete(oldest);
		}
		this.#save();
	}

	#forgetWhere(matches: (approval: Approval) => boolean): void {
		const approvals = this.#approvals();
		let changed = false;
		for (const [key, approval] of approvals) {
			if (!matches(approval)) continue;
			approvals.delete(key);
			changed = true;
		}
		if (changed) this.#save();
	}

	/** The chat was deleted. */
	forgetSession(sessionId: string): void {
		this.#forgetWhere((approval) => approval.sessionId === sessionId);
	}

	/** A grant of the person's ended or started anew: on one chat, that chat's approval (`chatId`); on anything wider, all of theirs. */
	forgetPerson(personId: string, chatId?: string): void {
		this.#forgetWhere(
			(approval) =>
				approval.personId === personId && (chatId === undefined || approval.sessionId === chatId),
		);
	}
}
