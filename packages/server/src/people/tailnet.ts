import {
	ACCESS_NAME_MAX_LENGTH,
	type AccessTailnetWait,
	normalizeAccessName,
	normalizeTailnetLogin,
	TAILNET_APPROVED_ROLE,
} from "@thinkrail/contracts";
import { ANONYMOUS, liveGrants, type Principal } from "../access";
import type { PeopleState } from "./flows";
import type { TailnetJoinRecord } from "./joins";
import type { StoredPerson } from "./store";

export const TAILNET_KEY_PREFIX = "tailscale:";

export const tailnetKey = (login: string): string => `${TAILNET_KEY_PREFIX}${login}`;

/** Whether a principal's `deviceId` is a tailnet key, so Tailscale mode changes end its connection. */
export const isTailnetKey = (deviceId: string | undefined): deviceId is string =>
	deviceId?.startsWith(TAILNET_KEY_PREFIX) ?? false;

/** Who LocalAPI WhoIs or `tailscale serve` says a request comes from. */
export interface TailnetIdentity {
	readonly loginName: string;
	readonly displayName: string;
	/** The machine's MagicDNS name, when WhoIs told it. */
	readonly nodeName?: string;
}

export interface TailnetAttribution {
	readonly principal: Principal;
	readonly waiting?: AccessTailnetWait;
	/** A person was provisioned or a join added, which People & devices must hear. */
	readonly changed: boolean;
}

function tailnetPrincipal(state: PeopleState, person: StoredPerson, key: string): Principal {
	return {
		id: person.id,
		kind: "person",
		grants: liveGrants(person.grants, state.now()),
		personId: person.id,
		deviceId: key,
		generation: state.store.generation(person.id),
	};
}

/** The person a tailnet key belongs to while Tailscale mode is on, else nobody. */
export function tailnetKeyPrincipal(state: PeopleState, key: string): Principal {
	if (!state.store.tailscale().enabled) return ANONYMOUS;
	const person = state.store.findByIdentity(key);
	return person ? tailnetPrincipal(state, person, key) : ANONYMOUS;
}

const nameOf = (identity: TailnetIdentity, login: string): string =>
	normalizeAccessName(identity.displayName.slice(0, ACCESS_NAME_MAX_LENGTH)) ??
	login.slice(0, ACCESS_NAME_MAX_LENGTH);

const machineOf = (identity: TailnetIdentity): string =>
	normalizeAccessName(identity.nodeName?.split(".")[0]?.slice(0, ACCESS_NAME_MAX_LENGTH)) ?? "";

/** A tailnet request no credential signed in: its login's person, a new person, or a join to decide on. */
export function attributeTailnet(
	state: PeopleState,
	identity: TailnetIdentity,
): TailnetAttribution {
	const settings = state.store.tailscale();
	const login = normalizeTailnetLogin(identity.loginName);
	if (!settings.enabled || !login) return { principal: ANONYMOUS, changed: false };
	const key = tailnetKey(login);
	const known = state.store.findByIdentity(key);
	if (known) return { principal: tailnetPrincipal(state, known, key), changed: false };
	const asked = state.joins.tailnetJoin(login);
	if (asked?.status === "denied") {
		const waiting = { loginName: login, status: "denied" } as const;
		return { principal: ANONYMOUS, waiting, changed: false };
	}
	const name = nameOf(identity, login);
	if (settings.newPeople !== "ask") {
		const person = state.store.addPerson({ name, role: settings.newPeople, identities: [key] });
		state.joins.forgetLogin(login);
		return { principal: tailnetPrincipal(state, person, key), changed: true };
	}
	const waiting = { loginName: login, status: "pending" } as const;
	if (asked) return { principal: ANONYMOUS, waiting, changed: false };
	state.joins.add({
		kind: "tailnet",
		login,
		personName: name,
		deviceName: machineOf(identity),
		role: TAILNET_APPROVED_ROLE,
	});
	return { principal: ANONYMOUS, waiting, changed: true };
}

/** An owner approved a tailnet login: its person exists from now on. */
export function admitTailnet(state: PeopleState, join: TailnetJoinRecord): void {
	const key = tailnetKey(join.login);
	if (state.store.findByIdentity(key)) return;
	state.store.addPerson({ name: join.personName, role: join.role, identities: [key] });
}
