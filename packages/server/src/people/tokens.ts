import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
	type AccessInviteSummary,
	type AccessRole,
	type AccessScope,
	base64UrlToBytes,
	INVITE_TTL_MINUTES,
	tokenMacInput,
} from "@thinkrail/contracts";

export const CLAIM_TTL_MS = 10 * 60_000;

const newToken = (): string => randomBytes(32).toString("base64url");

/** A link token's public name, base64url(SHA-256(token)): the only form of it the host ever receives. */
export function tokenIdOf(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("base64url");
}

/** HMAC-SHA256 keyed by the token over the device key and challenge: proof of the token, not the token. */
export function tokenMac(token: string, devicePublicKey: string, challenge: string): string {
	return createHmac("sha256", Buffer.from(token, "utf8"))
		.update(tokenMacInput(devicePublicKey, challenge))
		.digest("base64url");
}

/** Whether `mac` is HMAC-SHA256 keyed by the token over `input`, compared in constant time. */
export function verifyLinkMac(token: string, input: Uint8Array, mac: string): boolean {
	const provided = base64UrlToBytes(mac);
	if (!provided) return false;
	const expected = createHmac("sha256", Buffer.from(token, "utf8")).update(input).digest();
	return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function verifyTokenMac(
	token: string,
	devicePublicKey: string,
	challenge: string,
	mac: string,
): boolean {
	const provided = base64UrlToBytes(mac);
	if (!provided) return false;
	const expected = Buffer.from(tokenMac(token, devicePublicKey, challenge), "base64url");
	return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export interface LinkToken {
	readonly id: string;
	readonly token: string;
	readonly expiresAt: number;
}

/** The answer of looking a link token up by its id: the token, or why there is none. */
export type TokenLookup<T> = T | "expired" | "unknown";

/** The one claim token a host without an owner hands its terminal, re-minted on demand. */
export class ClaimTokens {
	readonly #now: () => number;
	#current: LinkToken | null = null;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	mint(): LinkToken {
		const token = newToken();
		this.#current = { id: tokenIdOf(token), token, expiresAt: this.#now() + CLAIM_TTL_MS };
		return this.#current;
	}

	find(id: string): TokenLookup<LinkToken> {
		if (this.#current?.id !== id) return "unknown";
		return this.#current.expiresAt > this.#now() ? this.#current : "expired";
	}

	live(): LinkToken | null {
		return this.#current && this.#current.expiresAt > this.#now() ? this.#current : null;
	}

	consume(): void {
		this.#current = null;
	}
}

export interface Invite extends LinkToken {
	readonly role: AccessRole;
	readonly forPersonId?: string;
	readonly requireApproval: boolean;
	readonly name?: string;
	/** A share: the role is granted on this scope only. */
	readonly scope?: AccessScope;
	readonly grantExpiresAt?: number;
	readonly createdAt: number;
}

export interface InviteInput {
	readonly role: AccessRole;
	readonly forPersonId?: string;
	readonly requireApproval?: boolean;
	readonly name?: string;
	readonly ttlMinutes?: number;
	readonly scope?: AccessScope;
	readonly grantTtlMinutes?: number;
}

function ttlMs(minutes: number | undefined): number {
	const value =
		typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
			? Math.min(minutes, INVITE_TTL_MINUTES.max)
			: INVITE_TTL_MINUTES.default;
	return Math.round(value * 60_000);
}

/** How long a share's access lasts, or undefined for no end. */
function grantTtlMs(minutes: number | undefined): number | undefined {
	return typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
		? Math.round(minutes * 60_000)
		: undefined;
}

/** The live invites, in memory only: a restart forgets every unused link. */
export class Invites {
	readonly #now: () => number;
	readonly #byId = new Map<string, Invite>();

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	create(input: InviteInput): Invite {
		const token = newToken();
		const now = this.#now();
		const grantTtl = input.scope ? grantTtlMs(input.grantTtlMinutes) : undefined;
		const invite: Invite = {
			id: tokenIdOf(token),
			token,
			role: input.role,
			...(input.forPersonId ? { forPersonId: input.forPersonId } : {}),
			requireApproval: input.requireApproval ?? true,
			...(input.name ? { name: input.name } : {}),
			...(input.scope ? { scope: { kind: input.scope.kind, id: input.scope.id } } : {}),
			...(grantTtl !== undefined ? { grantExpiresAt: now + grantTtl } : {}),
			createdAt: now,
			expiresAt: now + ttlMs(input.ttlMinutes),
		};
		this.#byId.set(invite.id, invite);
		return invite;
	}

	find(id: string): TokenLookup<Invite> {
		const invite = this.#byId.get(id);
		if (!invite) return "unknown";
		if (invite.expiresAt > this.#now()) return invite;
		this.#byId.delete(id);
		return "expired";
	}

	/** Removes the invite, reporting whether it was there. */
	delete(id: string): boolean {
		return this.#byId.delete(id);
	}

	forgetPerson(personId: string): void {
		for (const [id, invite] of this.#byId) {
			if (invite.forPersonId === personId) this.#byId.delete(id);
		}
	}

	list(): AccessInviteSummary[] {
		const now = this.#now();
		const live: AccessInviteSummary[] = [];
		for (const [id, invite] of this.#byId) {
			if (invite.expiresAt <= now) {
				this.#byId.delete(id);
				continue;
			}
			live.push({
				id,
				role: invite.role,
				...(invite.forPersonId ? { forPersonId: invite.forPersonId } : {}),
				requireApproval: invite.requireApproval,
				...(invite.name ? { name: invite.name } : {}),
				...(invite.scope ? { scope: invite.scope } : {}),
				...(invite.grantExpiresAt !== undefined ? { grantExpiresAt: invite.grantExpiresAt } : {}),
				createdAt: invite.createdAt,
				expiresAt: invite.expiresAt,
			});
		}
		return live;
	}
}
