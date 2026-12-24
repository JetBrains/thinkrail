import {
	type AccessRelayLink,
	type AccessState,
	type AccessTailscaleStatus,
	type Ack,
	isAccessScope,
	type MessageAuthor,
	type WsParams,
	type WsResult,
} from "@thinkrail/contracts";
import type { Principal } from "../access";
import {
	accessState,
	approvePendingJoin,
	cancelInvite,
	createInvite,
	denyPendingJoin,
	isTailnetKey,
	mintViewToken,
	peopleState,
	type Revoked,
	removePerson,
	renameDevice,
	renamePerson,
	revokeDevice,
	revokeGrant,
	rotateOwnerToken,
	setRole,
	setTailscale,
	summaryOf,
} from "../people";
import { listProjects } from "../projects";
import { resourceLocator } from "./accessGate";
import type { ViewerIdentity } from "./presence";

/** The host's link to its relay, which Settings shows and sets. */
export interface AccessRelayControl {
	status(): AccessRelayLink | null;
	link(url: string, token?: string): void;
	unlink(): void;
	unpair(): Promise<void>;
}

/** What the wire needs from the server around a change: tell the admins, and end what it revoked. */
export interface AccessWireHost {
	readonly publicUrls: readonly string[];
	readonly behindProxy: boolean;
	readonly relay: AccessRelayControl;
	publish(): void;
	close(matches: (principal: Principal) => boolean): void;
	tailscaleStatus(): Promise<AccessTailscaleStatus>;
}

let host: AccessWireHost | null = null;

export function setAccessWireHost(next: AccessWireHost | null): void {
	host = next;
}

/** `access.changed` to every admin connection. */
export function publishAccessChanged(): void {
	host?.publish();
}

function revokes(revoked: Revoked): (principal: Principal) => boolean {
	if ("deviceId" in revoked) return (principal) => principal.deviceId === revoked.deviceId;
	if ("personId" in revoked) return (principal) => principal.personId === revoked.personId;
	if ("signInIds" in revoked) {
		return ({ signInId }) => signInId !== undefined && revoked.signInIds.includes(signInId);
	}
	if ("tailnet" in revoked) return (principal) => isTailnetKey(principal.deviceId);
	return (principal) => principal.kind === "owner";
}

const OK: Ack = { ok: true };

/** The person a connection acts for, as their messages and answers name them; none for an unnamed owner. */
export function authorOf(principal: Principal | undefined): MessageAuthor | undefined {
	if (!principal || principal.kind === "anonymous") return undefined;
	const state = peopleState();
	const { personId, name } = summaryOf(state, principal);
	if (personId === undefined || name === undefined) return undefined;
	const device =
		principal.deviceId === undefined ? undefined : state.store.findDevice(principal.deviceId);
	return {
		personId,
		name,
		...(principal.deviceId !== undefined ? { deviceId: principal.deviceId } : {}),
		...(device ? { device: device.device.name } : {}),
	};
}

/** Who a connection is to the people looking at the same chat. */
export function viewerOf(principal: Principal): ViewerIdentity {
	const { personId, name } = summaryOf(peopleState(), principal);
	return {
		id: personId ?? principal.id,
		name: name ?? "",
		owner: principal.kind === "owner" || personId === peopleState().store.ownerPersonId(),
	};
}

/** Whether the host holds the resource a share names, so a share never grants a guess. */
function assertScopeExists(scope: unknown): void {
	if (scope === undefined) return;
	if (!isAccessScope(scope)) throw new Error("Invalid share.");
	const known =
		scope.kind === "project"
			? listProjects().some((project) => project.id === scope.id)
			: scope.kind === "workspace"
				? resourceLocator.projectOfWorkspace(scope.id) !== undefined
				: resourceLocator.workspaceOfSession(scope.id) !== undefined;
	if (!known) throw new Error("There is nothing to share by that id.");
}

/** `access.state` and the `access.changed` push: the people state, the public URLs and the relay link. */
export function currentAccessState(): AccessState {
	const state = accessState(peopleState(), host?.publicUrls ?? []);
	const relay = host?.relay.status();
	return {
		...state,
		...(host?.behindProxy
			? { behindProxy: true, tailscale: { ...state.tailscale, serve: false } }
			: {}),
		...(relay ? { relay } : {}),
	};
}

/** Closes every connection the change ended; each reconnects with what its person still holds. */
function endAccess(revoked: Revoked): void {
	host?.close(revokes(revoked));
}

/** `endAccess` once the reply has gone out, which may be travelling over one of those connections. */
export function endAccessAfterReply(revoked: Revoked): void {
	setTimeout(() => endAccess(revoked), 0);
}

function changed(revoked?: Revoked): Ack {
	publishAccessChanged();
	if (revoked) endAccess(revoked);
	return OK;
}

export const accessWire = {
	state: (): WsResult<"access.state"> => currentAccessState(),
	invite: (params: WsParams<"access.invite">): WsResult<"access.invite"> => {
		assertScopeExists(params.scope);
		const created = createInvite(peopleState(), params);
		publishAccessChanged();
		return created;
	},
	cancelInvite: (params: WsParams<"access.cancelInvite">): Ack => {
		cancelInvite(peopleState(), params.inviteId);
		return changed();
	},
	approveJoin: (params: WsParams<"access.approveJoin">): Ack => {
		return changed(approvePendingJoin(peopleState(), params.joinId));
	},
	denyJoin: (params: WsParams<"access.denyJoin">): Ack => {
		denyPendingJoin(peopleState(), params.joinId);
		return changed();
	},
	renamePerson: (params: WsParams<"access.renamePerson">): Ack => {
		renamePerson(peopleState(), params.personId, params.name);
		return changed();
	},
	renameDevice: (params: WsParams<"access.renameDevice">): Ack => {
		renameDevice(peopleState(), params.deviceId, params.name);
		return changed();
	},
	setRole: (params: WsParams<"access.setRole">): Ack =>
		changed(setRole(peopleState(), params.personId, params.role)),
	revokeDevice: (params: WsParams<"access.revokeDevice">): Ack =>
		changed(revokeDevice(peopleState(), params.deviceId)),
	removePerson: (params: WsParams<"access.removePerson">): Ack =>
		changed(removePerson(peopleState(), params.personId)),
	revokeGrant: (params: WsParams<"access.revokeGrant">): Ack =>
		changed(revokeGrant(peopleState(), params.personId, params.scope)),
	viewToken: (
		params: WsParams<"access.viewToken">,
		ctx: { readonly principal?: Principal },
	): WsResult<"access.viewToken"> => {
		if (!ctx.principal) throw new Error("A browser view needs a signed-in connection.");
		return mintViewToken(peopleState(), ctx.principal, params.workspaceId, params.path);
	},
	tailscaleStatus: (): Promise<AccessTailscaleStatus> =>
		host ? host.tailscaleStatus() : Promise.resolve({ available: false }),
	setTailscale: (params: WsParams<"access.setTailscale">): Ack => {
		if (params.serve === true && host?.behindProxy) {
			throw new Error(
				"This host runs behind another proxy, so logins from tailscale serve cannot be trusted.",
			);
		}
		const revoked = setTailscale(peopleState(), params);
		publishAccessChanged();
		if (revoked) endAccessAfterReply(revoked);
		return OK;
	},
	relayLink: (params: WsParams<"access.relayLink">): Ack => {
		if (!host) throw new Error("The host is stopping.");
		host.relay.link(params.url, params.token);
		return OK;
	},
	relayUnlink: (): Ack => {
		host?.relay.unlink();
		return OK;
	},
	relayUnpair: async (): Promise<Ack> => {
		if (!host) throw new Error("The host is stopping.");
		await host.relay.unpair();
		return OK;
	},
	rotateOwnerToken: (): WsResult<"access.rotateOwnerToken"> => {
		const { token, revoked } = rotateOwnerToken(peopleState());
		endAccessAfterReply(revoked);
		return { token };
	},
};
