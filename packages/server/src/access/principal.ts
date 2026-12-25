import {
	ACCESS_ROLES,
	type AccessResourceKind,
	type AccessRole,
	ROLE_METHOD_ACCESS,
} from "@thinkrail/contracts";

/** What a grant lets its holder do, each role including the ones before it. */
export const ROLES = ACCESS_ROLES;
export type Role = AccessRole;

export const ROLE_ACCESS = ROLE_METHOD_ACCESS;

export interface AccessResource {
	readonly kind: AccessResourceKind;
	readonly id: string;
}

export interface Grant {
	readonly role: Role;
	/** The resource the grant covers, with everything inside it; `host` covers the whole host. */
	readonly on: "host" | AccessResource;
	/** Epoch milliseconds after which the grant no longer counts. */
	readonly expiresAt?: number;
}

export interface Principal {
	readonly id: string;
	readonly kind: "owner" | "person" | "anonymous";
	readonly grants: readonly Grant[];
	/** The person a device session acts for. */
	readonly personId?: string;
	/** The device a session was signed in with, or a tailnet key (`tailscale:<login>`); revoking it ends the connection. */
	readonly deviceId?: string;
	/** The cookie session it was resolved from (never the cookie's value); signing that out ends the connection. */
	readonly signInId?: string;
	/**
	 * The authentication generation it was resolved at: its person's, or the owner token's. A sign-out
	 * everywhere, removal, role change or rotation moves it on, and a connection still carrying the old one is closed.
	 */
	readonly generation?: number;
}

/** The holder of the host's owner token: the person behind the host's own launcher and OS account. */
export const LOCAL_OWNER: Principal = {
	id: "owner",
	kind: "owner",
	grants: [{ role: "owner", on: "host" }],
};

/** A request that proved nothing: it reaches only the public routes. */
export const ANONYMOUS: Principal = { id: "anonymous", kind: "anonymous", grants: [] };
