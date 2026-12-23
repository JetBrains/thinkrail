import type { AccessRole } from "./access";

/** The roles a share may give: `full` in one chat still runs commands as the host's OS user, so it would reach past the chat. */
export const SHARE_ROLES = ["viewer", "prompter"] as const satisfies readonly AccessRole[];

export function isShareRole(role: AccessRole): boolean {
	return (SHARE_ROLES as readonly AccessRole[]).includes(role);
}

/** What a scoped grant covers: one project, workspace or chat, with everything inside it. */
export const ACCESS_SCOPE_KINDS = ["project", "workspace", "session"] as const;
export type AccessScopeKind = (typeof ACCESS_SCOPE_KINDS)[number];

export interface AccessScope {
	kind: AccessScopeKind;
	id: string;
}

export function isAccessScope(value: unknown): value is AccessScope {
	if (typeof value !== "object" || value === null) return false;
	const { kind, id } = value as Record<string, unknown>;
	return (
		typeof id === "string" &&
		id.length > 0 &&
		(ACCESS_SCOPE_KINDS as readonly unknown[]).includes(kind)
	);
}

export function sameScope(a: AccessScope, b: AccessScope): boolean {
	return a.kind === b.kind && a.id === b.id;
}

/** A grant on one project, workspace or chat, as People & devices, Share and the welcome show it. */
export interface AccessScopedGrant {
	role: AccessRole;
	scope: AccessScope;
	/** Epoch milliseconds after which the grant no longer counts. */
	expiresAt?: number;
}

/** `access.revokeGrant`: ends a person's grant on one scope; a person left without any grant is removed. */
export interface AccessRevokeGrantParams {
	personId: string;
	scope: AccessScope;
}

/** The Share dialog's expiry choices, in minutes; `null` never expires. */
export const SHARE_EXPIRY_MINUTES = [60, 24 * 60, 7 * 24 * 60, null] as const;

/** `presence.update`: the chat this connection shows (`null`: none), and whether its person is typing there. */
export interface PresenceUpdateParams {
	sessionId: string | null;
	typing?: boolean;
}

/** One person looking at a chat; several devices of one person are one viewer. */
export interface PresenceViewer {
	/** The person's id, or `owner` for the owner-token holder of a host without an owner person. */
	id: string;
	/** Empty for the owner-token holder of a host without an owner person. */
	name: string;
	owner: boolean;
	typing: boolean;
}

/** `presence.changed`: everyone who looks at the chat now. */
export interface PresenceChanged {
	sessionId: string;
	viewers: PresenceViewer[];
}

/** How long a `typing: true` counts without another update. */
export const PRESENCE_TYPING_MS = 6_000;

/** `client.subscribe`: the chats whose `pi.event` this connection wants; `null` (the default) is every chat. */
export interface ClientSubscribeParams {
	sessionIds: string[] | null;
}

/** The answers an owner gives a tool call a guest's message led to, in the order the dialog offers them. */
export const GUEST_APPROVAL_OPTIONS = ["once", "guest", "deny"] as const;
export type GuestApprovalOption = (typeof GUEST_APPROVAL_OPTIONS)[number];

/** Marks a select dialog as the guest tool approval: who drove the turn, and what the tool wants to do. */
export interface GuestApproval {
	/** The names of the guests whose messages led to the call. */
	guests: string[];
	tool: string;
}
