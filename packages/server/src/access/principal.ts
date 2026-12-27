import type { AccessResourceKind, MethodAccess } from "@thinkrail/contracts";

/** What a grant lets its holder do, each role including the ones before it. */
export const ROLES = ["viewer", "prompter", "full", "owner"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_ACCESS: { readonly [R in Role]: MethodAccess } = {
	viewer: "read",
	prompter: "write",
	full: "execute",
	owner: "admin",
};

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
	readonly kind: "owner" | "person";
	readonly grants: readonly Grant[];
}

/** The host's owner: the person behind the host's own launcher and OS account. */
export const LOCAL_OWNER: Principal = {
	id: "owner",
	kind: "owner",
	grants: [{ role: "owner", on: "host" }],
};
