import {
	type AccessResourceParam,
	accessIncludes,
	METHOD_POLICIES,
	type MethodAccess,
	type MethodPolicy,
	type WsMethodName,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	type AccessResource,
	type Grant,
	type Principal,
	ROLE_ACCESS,
	ROLES,
	type Role,
} from "./principal";

/** Where a resource lives, so a grant on a project or workspace covers what is inside it. */
export interface ResourceLocator {
	projectOfWorkspace(workspaceId: string): string | undefined;
	workspaceOfSession(sessionId: string): string | undefined;
	workspaceOfTerminal(terminalId: string): string | undefined;
	sessionOfDialog(dialogId: string): string | undefined;
}

export class AccessDeniedError extends CodedError<"ACCESS_DENIED"> {
	constructor() {
		super("ACCESS_DENIED", "This connection is not allowed to make this request.");
		this.name = "AccessDeniedError";
	}
}

const policyOf = (method: string): MethodPolicy | undefined =>
	Object.hasOwn(METHOD_POLICIES, method) ? METHOD_POLICIES[method as WsMethodName] : undefined;

const isLive = (grant: Grant, now: number): boolean =>
	grant.expiresAt === undefined || grant.expiresAt > now;

export const liveGrants = (grants: readonly Grant[], now: number = Date.now()): readonly Grant[] =>
	grants.filter((grant) => isLive(grant, now));

/** Whether a grant ran out since the principal was resolved, which never carries one that already had. */
export const hasLapsed = (principal: Principal, now: number = Date.now()): boolean =>
	principal.grants.some((grant) => !isLive(grant, now));

const allows = (grant: Grant, access: MethodAccess, now: number): boolean =>
	isLive(grant, now) && accessIncludes(ROLE_ACCESS[grant.role], access);

function valueAt(params: unknown, path: string): unknown {
	let value = params;
	for (const key of path.split(".")) {
		if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

function namedResources(
	params: unknown,
	on: readonly AccessResourceParam[] | undefined,
): AccessResource[] {
	const resources: AccessResource[] = [];
	for (const [kind, path] of on ?? []) {
		const value = valueAt(params, path);
		const ids = Array.isArray(value) ? value : [value];
		for (const id of ids) if (typeof id === "string") resources.push({ kind, id });
	}
	return resources;
}

/** Every resource the given one lives in, nearest first, or undefined when the host does not know it. */
function ancestorsOf(
	resource: AccessResource,
	locator: ResourceLocator,
): AccessResource[] | undefined {
	const within = (kind: AccessResource["kind"], id: string | undefined) => {
		if (id === undefined) return undefined;
		const parent: AccessResource = { kind, id };
		const above = ancestorsOf(parent, locator);
		return above && [parent, ...above];
	};
	switch (resource.kind) {
		case "project":
			return [];
		case "workspace":
			return within("project", locator.projectOfWorkspace(resource.id));
		case "session":
			return within("workspace", locator.workspaceOfSession(resource.id));
		case "terminal":
			return within("workspace", locator.workspaceOfTerminal(resource.id));
		case "dialog":
			return within("session", locator.sessionOfDialog(resource.id));
	}
}

/** The highest role the principal holds on the whole host now, or null when it holds none. */
export function hostRoleOf(principal: Principal, now: number = Date.now()): Role | null {
	let best: Role | null = null;
	for (const grant of principal.grants) {
		if (grant.on !== "host" || !isLive(grant, now)) continue;
		if (best === null || ROLES.indexOf(grant.role) > ROLES.indexOf(best)) best = grant.role;
	}
	return best;
}

/** Whether a host grant lets the principal do anything at `access`, whatever it names. */
export function hasHostAccess(
	principal: Principal,
	access: MethodAccess,
	now: number = Date.now(),
): boolean {
	const role = hostRoleOf(principal, now);
	return role !== null && accessIncludes(ROLE_ACCESS[role], access);
}

const sameResource = (a: AccessResource, b: AccessResource | "host"): boolean =>
	b !== "host" && a.kind === b.kind && a.id === b.id;

/** Whether any live grant, on the host or on one resource, reaches `access`. */
export function holdsGrant(
	principal: Principal,
	access: MethodAccess,
	now: number = Date.now(),
): boolean {
	return principal.grants.some((grant) => allows(grant, access, now));
}

/** Whether a live grant reaching `access` covers the resource: on the host, on it, or on something it lives in. */
export function canReach(
	principal: Principal,
	access: MethodAccess,
	resource: AccessResource,
	locator: ResourceLocator,
	now: number = Date.now(),
): boolean {
	const usable = principal.grants.filter((grant) => allows(grant, access, now));
	if (usable.some((grant) => grant.on === "host")) return true;
	if (usable.length === 0) return false;
	const ancestors = ancestorsOf(resource, locator);
	if (!ancestors) return false;
	return usable.some((grant) =>
		[resource, ...ancestors].some((candidate) => sameResource(candidate, grant.on)),
	);
}

/** Whether a catalog shows the resource: the principal reaches it, or holds a live grant inside it. */
export function canSee(
	principal: Principal,
	access: MethodAccess,
	resource: AccessResource,
	locator: ResourceLocator,
	now: number = Date.now(),
): boolean {
	if (canReach(principal, access, resource, locator, now)) return true;
	return principal.grants.some((grant) => {
		if (grant.on === "host" || !allows(grant, access, now)) return false;
		return ancestorsOf(grant.on, locator)?.some((ancestor) => sameResource(ancestor, resource));
	});
}

/** Refuses access the principal's grants do not cover; the rules are in this module's SPEC. */
export function authorizeAccess(
	principal: Principal,
	access: MethodAccess,
	resources: readonly AccessResource[],
	locator: ResourceLocator,
	now: number = Date.now(),
): void {
	const usable = principal.grants.filter((grant) => allows(grant, access, now));
	if (usable.some((grant) => grant.on === "host")) return;
	if (resources.length === 0) throw new AccessDeniedError();
	const named = resources.map((resource) => ({
		resource,
		ancestors: ancestorsOf(resource, locator),
	}));
	for (const { resource, ancestors } of named) {
		if (!ancestors) throw new AccessDeniedError();
		const locatesAnother = named.some(
			(other) =>
				other.resource !== resource &&
				other.ancestors?.some((ancestor) => sameResource(ancestor, resource)),
		);
		if (locatesAnother) continue;
		const covered = usable.some((grant) =>
			[resource, ...ancestors].some((candidate) => sameResource(candidate, grant.on)),
		);
		if (!covered) throw new AccessDeniedError();
	}
}

/** Refuses a wire request its method's policy (`METHOD_POLICIES`) and the principal's grants do not allow. */
export function authorize(
	principal: Principal,
	method: string,
	params: unknown,
	locator: ResourceLocator,
	now: number = Date.now(),
): void {
	const policy = policyOf(method);
	const access = policy?.access ?? "admin";
	const resources = policy ? namedResources(params, policy.on) : [];
	if ((policy?.shared || policy?.lists) && resources.length === 0) {
		if (!holdsGrant(principal, access, now)) throw new AccessDeniedError();
		return;
	}
	if (policy?.lists) {
		for (const resource of resources) {
			if (!canSee(principal, access, resource, locator, now)) throw new AccessDeniedError();
		}
		return;
	}
	authorizeAccess(principal, access, resources, locator, now);
}
