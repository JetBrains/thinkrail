export {
	AccessDeniedError,
	authorize,
	authorizeAccess,
	canReach,
	canSee,
	hasHostAccess,
	hasLapsed,
	holdsGrant,
	hostRoleOf,
	liveGrants,
	type ResourceLocator,
} from "./authorize";
export {
	type AccessResource,
	ANONYMOUS,
	type Grant,
	LOCAL_OWNER,
	type Principal,
	ROLE_ACCESS,
	ROLES,
	type Role,
} from "./principal";
