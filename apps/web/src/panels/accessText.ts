import {
	ACCESS_ROLES,
	ACCESS_SCOPE_KINDS,
	type AccessPerson,
	type AccessRole,
	type AccessScope,
	type AccessScopedGrant,
	type AccessScopeKind,
	type PendingJoin,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import type { Translator } from "@thinkrail/locales/react";
import { selectLiveGrants } from "../store";
import { ROLE_COPY } from "./InviteDialog";

const SHARE_COPY = {
	session: "settings.people.shares.session",
	workspace: "settings.people.shares.workspace",
	project: "settings.people.shares.project",
} as const satisfies Record<AccessScopeKind, MessageKey>;

/** What a request or an invite asks for: "1 chat: Prompter", or the whole host. */
export function accessText(
	t: Translator,
	role: AccessRole,
	scope: AccessScope | undefined,
): string {
	const label = t(ROLE_COPY[role].label);
	return scope
		? t(SHARE_COPY[scope.kind], { count: 1, role: label })
		: t("settings.people.shares.host", { role: label });
}

export function sharesText(t: Translator, grants: readonly AccessScopedGrant[]): string[] {
	return ACCESS_SCOPE_KINDS.flatMap((kind) =>
		ACCESS_ROLES.flatMap((role) => {
			const count = grants.filter((g) => g.scope.kind === kind && g.role === role).length;
			return count === 0 ? [] : [t(SHARE_COPY[kind], { count, role: t(ROLE_COPY[role].label) })];
		}),
	);
}

/** All a waiting device may do once approved: what it asks for, and for a new device of somebody here everything they hold. */
export function joinAccessText(
	t: Translator,
	{ forPersonId, role, scope }: PendingJoin,
	people: readonly AccessPerson[],
	now: number,
): string {
	const person = people.find(({ id }) => id === forPersonId);
	if (!person) return accessText(t, role, scope);
	const kept = selectLiveGrants(person, now).filter(
		(grant) => grant.scope.kind !== scope?.kind || grant.scope.id !== scope.id,
	);
	return [
		...(person.role ? [accessText(t, person.role, undefined)] : []),
		...sharesText(t, scope ? [...kept, { role, scope }] : kept),
	].join(" · ");
}
