export { HostChannelKey } from "./channelKey";
export {
	AccessFlowError,
	attributeGateway,
	claim,
	createPeopleState,
	devicePrincipal,
	deviceSeen,
	gatewayGuestOf,
	gatewayJoin,
	isCurrentPrincipal,
	issueChallenge,
	join,
	joinStatus,
	liveClaimToken,
	mintClaimToken,
	mintViewToken,
	ownerSignIn,
	type PeopleState,
	pendingJoinPolled,
	principalFor,
	type Revoked,
	type SignedIn,
	scopedGrantsOf,
	signIn,
	signOut,
	summaryOf,
	viewPrincipal,
	type WhoamiExtras,
	whoami,
} from "./flows";
export {
	bindGatewayOwner,
	encodeGatewayLink,
	type GatewayLink,
	GatewayVerifier,
	newGatewaySecret,
	parseGatewayLink,
	readGatewayLink,
	signGatewayPrincipal,
} from "./gateway";
export { fingerprintOf, type HostIdentity, hostIdOf, loadIdentity } from "./identity";
export {
	accessState,
	approvePendingJoin,
	cancelInvite,
	createInvite,
	denyPendingJoin,
	mintOwnerLink,
	type PersonDevices,
	peopleDevices,
	removePerson,
	renameDevice,
	renamePerson,
	revokeDevice,
	revokeGrant,
	rotateOwnerToken,
	setRole,
	setTailscale,
	signOutPerson,
} from "./manage";
export { OWNER_TOKEN_ENV } from "./ownerToken";
export { readSecretFile, writeSecretFile } from "./secretFile";
export { peopleState, resetPeopleState, storedOwnerToken } from "./service";
export {
	attributeTailnet,
	isTailnetKey,
	type TailnetAttribution,
	type TailnetIdentity,
} from "./tailnet";
export { tokenIdOf, tokenMac } from "./tokens";
