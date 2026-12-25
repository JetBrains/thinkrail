import { randomBytes } from "node:crypto";
import type { AccessJoinStatus, AccessRole, AccessScope, PendingJoin } from "@thinkrail/contracts";

export const JOIN_TTL_MS = 10 * 60_000;
/** How long a decided join still answers its status, so the waiting device learns the outcome. */
const DECIDED_RETENTION_MS = 10 * 60_000;

interface JoinBase {
	readonly id: string;
	readonly personName: string;
	readonly deviceName: string;
	readonly role: AccessRole;
	/** A share: the role is granted on this scope only, until `grantExpiresAt` when set. */
	readonly scope?: AccessScope;
	readonly grantExpiresAt?: number;
	readonly createdAt: number;
	readonly expiresAt: number;
	status: "pending" | "approved" | "denied";
	decidedAt?: number;
}

/** A device that opened an invite needing approval. */
export interface DeviceJoinRecord extends JoinBase {
	readonly kind: "device";
	readonly devicePublicKey: string;
	/** The person already on this host it is for: they get the grant and, unless `grantOnly`, the device. */
	readonly forPersonId?: string;
	/** Somebody already known here opened a share: approval gives them its grant and adds no device. */
	readonly grantOnly?: true;
	readonly code: string;
}

/** A tailnet login that is nobody on this host yet, asking while new tailnet people are asked about. */
export interface TailnetJoinRecord extends JoinBase {
	readonly kind: "tailnet";
	readonly login: string;
}

/** A gateway-signed person who opened an invite needing approval; the grant goes to their `gateway:` key. */
export interface GatewayJoinRecord extends JoinBase {
	readonly kind: "gateway";
	readonly key: string;
	readonly code: string;
}

export type JoinRecord = DeviceJoinRecord | TailnetJoinRecord | GatewayJoinRecord;

type Decided = "id" | "createdAt" | "expiresAt" | "status" | "decidedAt";
export type JoinInput =
	| Omit<DeviceJoinRecord, Decided>
	| Omit<TailnetJoinRecord, Decided>
	| Omit<GatewayJoinRecord, Decided>;

/** Joins waiting for an owner's approval, in memory. */
export class Joins {
	readonly #now: () => number;
	readonly #byId = new Map<string, JoinRecord>();

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	#prune(now: number): void {
		for (const [id, join] of this.#byId) {
			const end =
				join.decidedAt !== undefined
					? join.decidedAt + DECIDED_RETENTION_MS
					: join.expiresAt + DECIDED_RETENTION_MS;
			if (end <= now) this.#byId.delete(id);
		}
	}

	add(input: JoinInput): JoinRecord {
		const now = this.#now();
		this.#prune(now);
		const join: JoinRecord = {
			...input,
			id: randomBytes(16).toString("base64url"),
			createdAt: now,
			expiresAt: Math.min(now + JOIN_TTL_MS, input.grantExpiresAt ?? Number.POSITIVE_INFINITY),
			status: "pending",
		};
		this.#byId.set(join.id, join);
		return join;
	}

	/** A join still waiting for a decision, or undefined. */
	pendingJoin(id: string): JoinRecord | undefined {
		const join = this.#byId.get(id);
		return join?.status === "pending" && join.expiresAt > this.#now() ? join : undefined;
	}

	status(id: string): AccessJoinStatus | undefined {
		const now = this.#now();
		this.#prune(now);
		const join = this.#byId.get(id);
		if (!join) return undefined;
		if (join.status === "pending" && join.expiresAt <= now) return "expired";
		return join.status;
	}

	/** The login's join still waiting, or refused within the retention window; undefined lets it ask again. */
	tailnetJoin(login: string): TailnetJoinRecord | undefined {
		const now = this.#now();
		this.#prune(now);
		for (const join of this.#byId.values()) {
			if (join.kind !== "tailnet" || join.login !== login) continue;
			if (join.status === "denied" || (join.status === "pending" && join.expiresAt > now)) {
				return join;
			}
		}
		return undefined;
	}

	/** The login is somebody on this host now, so it neither waits nor stays refused. */
	forgetLogin(login: string): void {
		for (const [id, join] of this.#byId) {
			if (join.kind === "tailnet" && join.login === login) this.#byId.delete(id);
		}
	}

	decide(id: string, status: "approved" | "denied"): void {
		const join = this.#byId.get(id);
		if (!join) return;
		join.status = status;
		join.decidedAt = this.#now();
	}

	/** Denies every waiting join of a person who was removed. */
	forgetPerson(personId: string): void {
		for (const join of this.#byId.values()) {
			if (join.kind === "device" && join.status === "pending" && join.forPersonId === personId) {
				this.decide(join.id, "denied");
			}
		}
	}

	/** Denies every waiting join a device sent as itself, once it was revoked. */
	forgetDevice(publicKey: string): void {
		for (const join of this.#byId.values()) {
			if (
				join.kind === "device" &&
				join.status === "pending" &&
				join.grantOnly &&
				join.devicePublicKey === publicKey
			) {
				this.decide(join.id, "denied");
			}
		}
	}

	pending(): PendingJoin[] {
		const now = this.#now();
		const waiting: PendingJoin[] = [];
		for (const join of this.#byId.values()) {
			if (join.status !== "pending" || join.expiresAt <= now) continue;
			waiting.push({
				id: join.id,
				personName: join.personName,
				deviceName: join.deviceName,
				role: join.role,
				...(join.scope ? { scope: join.scope } : {}),
				...(join.grantExpiresAt !== undefined ? { grantExpiresAt: join.grantExpiresAt } : {}),
				...(join.kind === "device"
					? {
							code: join.code,
							...(join.forPersonId && !join.grantOnly ? { forPersonId: join.forPersonId } : {}),
						}
					: join.kind === "gateway"
						? { code: join.code }
						: { tailnetLogin: join.login }),
				createdAt: join.createdAt,
				expiresAt: join.expiresAt,
			});
		}
		return waiting;
	}
}
