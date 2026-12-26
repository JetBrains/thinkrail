import {
	ACCESS_REQUEST_HEADER,
	GATEWAY_API_ROUTE,
	type GatewayApiParams,
	type GatewayApiResult,
	type GatewayApiRoute,
	type GatewayErrorCode,
	type GatewaySpawnerSetting,
	type GatewayState,
	isGatewayProviderKind,
} from "@thinkrail/contracts";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { hasHostAccess, type Principal } from "../access";
import {
	accessState,
	approvePendingJoin,
	cancelInvite,
	createInvite,
	denyPendingJoin,
	type PeopleState,
	type Revoked,
	removePerson,
	revokeDevice,
	signOutPerson,
} from "../people";
import type { PersonHosts } from "./hosts";
import { parseSpawnerSetting } from "./spawnerSetting";
import { GatewayInputError, type GatewayStore } from "./store";

const MAX_BODY_BYTES = 64 * 1024;
const STATUS: { readonly [C in GatewayErrorCode]: number } = {
	"invalid-request": 400,
	"missing-header": 403,
	"foreign-origin": 403,
	forbidden: 403,
	"not-found": 404,
	"host-failed": 502,
	"host-stopped": 409,
};

export interface AdminApiOptions {
	readonly people: () => PeopleState;
	readonly store: GatewayStore;
	readonly hosts: PersonHosts;
	readonly publicUrls: readonly string[];
	/** A person was removed or a device revoked: the proxied connections it carried end now. */
	readonly onRevoked: (revoked: Revoked) => void;
	/** A person's host is closed, for good or until an admin starts it: whoever is connected to it, their guests too, is disconnected now. */
	readonly onHostClosed: (personId: string) => void;
	/** The Spawner setting new hosts start under, and switching it; null when the backend is fixed. */
	readonly spawner: {
		setting(): GatewaySpawnerSetting | undefined;
		/** Builds the setting's backend (an invalid one throws `SPAWNER_INVALID_SPEC`), keeps it and uses it for new hosts. */
		choose(setting: GatewaySpawnerSetting): void;
	} | null;
}

class RequestError extends Error {
	readonly code: GatewayErrorCode;
	constructor(code: GatewayErrorCode) {
		super(code);
		this.code = code;
	}
}

const reply = (body: unknown, status = 200): Response =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const refuse = (code: GatewayErrorCode): Response => reply({ error: code }, STATUS[code]);

/** A refused gateway request, `{ error }` with its status. */
export const gatewayRefusal = refuse;

function foreignOrigin(req: Request, url: URL): boolean {
	const origin = req.headers.get("origin");
	if (origin !== null && origin !== url.origin) return true;
	const site = req.headers.get("sec-fetch-site");
	return site !== null && site !== "same-origin" && site !== "none";
}

function id(value: unknown): string {
	if (typeof value !== "string" || value === "" || value.length > 256) {
		throw new RequestError("invalid-request");
	}
	return value;
}

type Body = Record<string, unknown>;

const PARSERS: { readonly [R in GatewayApiRoute]: (body: Body) => GatewayApiParams[R] } = {
	invite: (body) => ({
		admin: body.admin === true,
		...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
		...(body.forPersonId === undefined ? {} : { forPersonId: id(body.forPersonId) }),
		...(typeof body.ttlMinutes === "number" ? { ttlMinutes: body.ttlMinutes } : {}),
	}),
	"cancel-invite": (body) => ({ inviteId: id(body.inviteId) }),
	approve: (body) => ({ joinId: id(body.joinId) }),
	deny: (body) => ({ joinId: id(body.joinId) }),
	"remove-person": (body) => ({ personId: id(body.personId) }),
	"revoke-device": (body) => ({ deviceId: id(body.deviceId) }),
	host: (body) => {
		const action = body.action;
		if (action !== "start" && action !== "stop" && action !== "restart") {
			throw new RequestError("invalid-request");
		}
		return { personId: id(body.personId), action };
	},
	provider: (body) => {
		if (!isGatewayProviderKind(body.kind)) throw new RequestError("invalid-request");
		return {
			...(typeof body.id === "string" ? { id: body.id } : {}),
			name: String(body.name ?? ""),
			kind: body.kind,
			baseUrl: String(body.baseUrl ?? ""),
			...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
			models: Array.isArray(body.models) ? body.models.map(String) : [],
		};
	},
	"remove-provider": (body) => ({ providerId: id(body.providerId) }),
	"model-access": (body) => {
		if (typeof body.enabled !== "boolean") throw new RequestError("invalid-request");
		return { personId: id(body.personId), enabled: body.enabled };
	},
	spawner: (body) => {
		try {
			return parseSpawnerSetting(body);
		} catch {
			throw new RequestError("invalid-request");
		}
	},
};

const isRoute = (route: string): route is GatewayApiRoute => Object.hasOwn(PARSERS, route);

async function readBody(req: Request): Promise<Body> {
	const raw = await req.text();
	if (raw.length > MAX_BODY_BYTES) throw new RequestError("invalid-request");
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		throw new RequestError("invalid-request");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		throw new RequestError("invalid-request");
	}
	return body as Body;
}

function codeOf(error: unknown): GatewayErrorCode | null {
	if (error instanceof RequestError) return error.code;
	if (error instanceof GatewayInputError) return "invalid-request";
	const code = errorCodeOf(error);
	if (code === "ACCESS_UNKNOWN") return "not-found";
	if (code?.startsWith("SPAWNER_") || code === "GATEWAY_HOST_UNREACHABLE") return "host-failed";
	if (error instanceof Error && error.name === "OwnerPersonError") return "invalid-request";
	return null;
}

/** `/gateway/api/*`: the admin surface's state and actions, from the gateway origin, for a principal holding the gateway's admin. */
export function createAdminApi(options: AdminApiOptions) {
	const { people, store, hosts, publicUrls, onRevoked, onHostClosed, spawner } = options;

	const state = async (): Promise<GatewayState> => {
		const access = accessState(people(), publicUrls);
		const setting = spawner?.setting();
		return {
			access,
			hosts: await Promise.all(access.people.map((person) => hosts.statusOf(person.id))),
			revoked: store.revokedPeople(),
			providers: store.providers(),
			usage: store.usage(),
			...(setting ? { spawner: setting } : {}),
		};
	};

	const known = (personId: string): string => {
		if (!people().store.person(personId)) throw new RequestError("not-found");
		return personId;
	};

	const handlers: {
		readonly [R in GatewayApiRoute]: (params: GatewayApiParams[R]) => Promise<GatewayApiResult<R>>;
	} = {
		invite: async ({ admin, name, forPersonId, ttlMinutes }) => {
			if (forPersonId && store.isBeingRemoved(forPersonId))
				throw new RequestError("invalid-request");
			const invite = createInvite(people(), {
				role: admin ? "owner" : "full",
				requireApproval: true,
				...(name ? { name } : {}),
				...(forPersonId ? { forPersonId } : {}),
				...(ttlMinutes ? { ttlMinutes } : {}),
			});
			return { state: await state(), invite };
		},
		"cancel-invite": async ({ inviteId }) => {
			cancelInvite(people(), inviteId);
			return state();
		},
		approve: async ({ joinId }) => {
			approvePendingJoin(people(), joinId);
			return state();
		},
		deny: async ({ joinId }) => {
			denyPendingJoin(people(), joinId);
			return state();
		},
		"remove-person": async ({ personId }) => {
			onRevoked(signOutPerson(people(), personId));
			store.beginRemoval(personId);
			onHostClosed(personId);
			await hosts.retire(personId);
			removePerson(people(), personId);
			store.endRemoval(personId);
			return state();
		},
		"revoke-device": async ({ deviceId }) => {
			const { owner, devices } =
				accessState(people(), publicUrls).people.find((person) =>
					person.devices.some((device) => device.id === deviceId),
				) ?? {};
			if (owner && devices?.length === 1) throw new RequestError("invalid-request");
			onRevoked(revokeDevice(people(), deviceId));
			return state();
		},
		host: async ({ personId, action }) => {
			const acting = hosts.act(known(personId), action);
			if (action === "stop") onHostClosed(personId);
			await acting;
			return state();
		},
		provider: async (draft) => {
			store.saveProvider(draft);
			await hosts.pushAll();
			return state();
		},
		"remove-provider": async ({ providerId }) => {
			store.removeProvider(providerId);
			await hosts.pushAll();
			return state();
		},
		"model-access": async ({ personId, enabled }) => {
			store.setModelAccess(known(personId), enabled);
			await hosts.pushModels(personId);
			return state();
		},
		spawner: async (setting) => {
			if (!spawner) throw new RequestError("invalid-request");
			try {
				spawner.choose(setting);
			} catch (error) {
				if (errorCodeOf(error) === "SPAWNER_INVALID_SPEC")
					throw new RequestError("invalid-request");
				throw error;
			}
			return state();
		},
	};

	const run = <R extends GatewayApiRoute>(route: R, body: Body) =>
		handlers[route](PARSERS[route](body));

	return async (req: Request, url: URL, principal: Principal): Promise<Response> => {
		if (foreignOrigin(req, url)) return refuse("foreign-origin");
		if (!hasHostAccess(principal, "admin")) return refuse("forbidden");
		const route = url.pathname.slice(GATEWAY_API_ROUTE.length);
		try {
			if (req.method === "GET" || req.method === "HEAD") {
				return route === "state" ? reply(await state()) : refuse("not-found");
			}
			if (req.method !== "POST") return refuse("invalid-request");
			if (req.headers.get(ACCESS_REQUEST_HEADER.name) !== ACCESS_REQUEST_HEADER.value) {
				return refuse("missing-header");
			}
			if (!isRoute(route)) return refuse("not-found");
			return reply(await run(route, await readBody(req)));
		} catch (error) {
			const code = codeOf(error);
			if (code === null) throw error;
			return refuse(code);
		}
	};
}
