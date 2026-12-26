import type { AccessInviteCreated, AccessState } from "./access";

/** The team server's own routes, on its own origin and kept from every person's host origin. */
export const GATEWAY_ROUTE = "/gateway/";
export const GATEWAY_ACCESS_ROUTE = "/gateway/access/";
export const GATEWAY_API_ROUTE = "/gateway/api/";
export const GATEWAY_CLAIM_PATH = "/gateway/claim";
export const GATEWAY_JOIN_PATH = "/gateway/join";
/** `POST` on the gateway origin by a signed-in person: a one-time token for their own host's origin. */
export const GATEWAY_HANDOFF_ROUTE = "/gateway/handoff";
/** A form `POST` on a person's host origin, from the gateway origin: redeems the handoff token. */
export const GATEWAY_HOST_SIGN_IN_PATH = "/gateway/sign-in";
/** The form field the handoff token rides in. */
export const GATEWAY_HANDOFF_TOKEN_FIELD = "token";
/** The form field naming the path the host origin opens once signed in, `/` when absent. */
export const GATEWAY_HANDOFF_NEXT_FIELD = "next";
/** On the gateway page's URL: the host port a visitor without a session there was sent from, and its path. */
export const GATEWAY_HOST_PORT_PARAM = "port";
export const GATEWAY_NEXT_PARAM = "next";
/** On a person's host's socket only, asked as its owner: whether another gateway person may reach it. */
export const GATEWAY_GUEST_ROUTE = "/gateway/guest";
/** The model proxy: `/llm/<provider>/…` with a person's token, on the gateway's loopback listener. */
export const GATEWAY_LLM_ROUTE = "/llm/";
/** On a person's host's unix socket only: the gateway hands it the shared providers' pi entries. */
export const GATEWAY_MODELS_ROUTE = "/gateway/models";
/** The gateway-signed principal a person's host trusts on its unix socket, and nowhere else. */
export const GATEWAY_PRINCIPAL_HEADER = "x-thinkrail-gateway-principal";
/** The pi providers a person's host gets from the gateway: `gateway-<provider id>`. */
export const GATEWAY_MODEL_PROVIDER_PREFIX = "gateway-";

export const GATEWAY_PROVIDER_KINDS = ["anthropic", "openai-compatible"] as const;
export type GatewayProviderKind = (typeof GATEWAY_PROVIDER_KINDS)[number];

export function isGatewayProviderKind(value: unknown): value is GatewayProviderKind {
	return typeof value === "string" && (GATEWAY_PROVIDER_KINDS as readonly string[]).includes(value);
}

/** An admin-shared API-key provider as the admin surface sees it: its key is never sent back. */
export interface GatewayProvider {
	id: string;
	name: string;
	kind: GatewayProviderKind;
	/** The upstream API base the gateway forwards to, e.g. `https://api.anthropic.com`. */
	baseUrl: string;
	/** Model ids offered; empty takes the provider's built-in catalog (Anthropic). */
	models: string[];
	createdAt: number;
	updatedAt: number;
}

/** Saving a provider: `apiKey` is required for a new one and replaces the stored key when given. */
export interface GatewayProviderDraft {
	id?: string;
	name: string;
	kind: GatewayProviderKind;
	baseUrl: string;
	apiKey?: string;
	models: string[];
}

export type GatewayHostStatus = "running" | "stopped" | "missing";

/** Why a person's host could not be reached or started, by the spawner's code. */
export type GatewayHostError =
	| "SPAWNER_UNSUPPORTED"
	| "SPAWNER_INVALID_SPEC"
	| "SPAWNER_COMMAND_FAILED"
	| "SPAWNER_START_TIMEOUT"
	| "SPAWNER_HOME_OPEN"
	| "GATEWAY_HOST_UNREACHABLE";

export interface GatewayHost {
	personId: string;
	status: GatewayHostStatus | null;
	error?: GatewayHostError;
	/** The earlier Spawner setting it was started under, which it keeps until restarted. */
	outdated?: GatewaySpawnerSetting;
	/** An admin stopped it: it stays stopped, whoever opens it, until an admin starts it. */
	held?: true;
}

/** How the gateway runs each person's host: under their own OS user, or in their own container. */
export const GATEWAY_SPAWNER_KINDS = ["os-user", "container"] as const;
export type GatewaySpawnerKind = (typeof GATEWAY_SPAWNER_KINDS)[number];
export const GATEWAY_CONTAINER_ENGINES = ["docker", "podman"] as const;
export type GatewayContainerEngine = (typeof GATEWAY_CONTAINER_ENGINES)[number];

/** The gateway's Spawner setting (`spawner.json`), for hosts it starts from now on. */
export type GatewaySpawnerSetting =
	| { kind: "os-user" }
	| { kind: "container"; engine: GatewayContainerEngine; image: string; network?: string };

/** What one person spent through one shared provider, as the provider's responses reported it. */
export interface GatewayUsage {
	personId: string;
	providerId: string;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	lastUsedAt: number;
}

/** `GET /gateway/api/state`: everything the admin surface shows. */
export interface GatewayState {
	access: AccessState;
	hosts: GatewayHost[];
	/** Person ids whose model-proxy token the admin revoked. */
	revoked: string[];
	providers: GatewayProvider[];
	usage: GatewayUsage[];
	/** The Spawner setting new hosts start under; absent when this gateway's backend is fixed. */
	spawner?: GatewaySpawnerSetting;
}

export type GatewayHostAction = "start" | "stop" | "restart";

/** `POST /gateway/handoff`'s body: another person's host port to open, by a grant or a live invite there. */
export interface GatewayHandoffRequest {
	/** Absent, or the person's own port: their own host. */
	port?: number;
	/** base64url SHA-256 of a Share link's token, which lets a guest without a grant reach the join flow. */
	inviteId?: string;
}

/** `POST /gateway/handoff`: the host origin, and the token that signs this browser in there once. */
export interface GatewayHandoff {
	origin: string;
	token: string;
	expiresAt: number;
}

/** `GET /gateway/guest?person=<id>[&invite=<id>]`: whether that gateway person holds a live grant on the host, or the invite is live. */
export interface GatewayGuest {
	granted: boolean;
	invited: boolean;
}

const MAX_NEXT_PATH = 2048;

/** A path a host origin may open after the sign-in: same-origin, absolute, no scheme-relative `//` or backslash. */
export function isGatewayNextPath(value: unknown): value is string {
	if (typeof value !== "string" || value.length > MAX_NEXT_PATH) return false;
	if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return false;
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 32 || code === 127) return false;
	}
	return !value.includes("#");
}

/** Every admin `POST /gateway/api/<route>` and what it takes; each answers the new `GatewayState`. */
export interface GatewayApiParams {
	/** `forPersonId`: the link adds a device to that person instead of a new person. `ttlMinutes` as in `AccessInviteParams`. */
	invite: { admin?: boolean; name?: string; forPersonId?: string; ttlMinutes?: number };
	"cancel-invite": { inviteId: string };
	approve: { joinId: string };
	deny: { joinId: string };
	"remove-person": { personId: string };
	"revoke-device": { deviceId: string };
	host: { personId: string; action: GatewayHostAction };
	provider: GatewayProviderDraft;
	"remove-provider": { providerId: string };
	"model-access": { personId: string; enabled: boolean };
	spawner: GatewaySpawnerSetting;
}

export type GatewayApiRoute = keyof GatewayApiParams;

export interface GatewayInviteResult {
	state: GatewayState;
	invite: AccessInviteCreated;
}

export type GatewayApiResult<R extends GatewayApiRoute> = R extends "invite"
	? GatewayInviteResult
	: GatewayState;

export const GATEWAY_ERROR_CODES = [
	"invalid-request",
	"missing-header",
	"foreign-origin",
	"forbidden",
	"not-found",
	"host-failed",
	"host-stopped",
] as const;
export type GatewayErrorCode = (typeof GATEWAY_ERROR_CODES)[number];

export function isGatewayErrorCode(value: unknown): value is GatewayErrorCode {
	return typeof value === "string" && (GATEWAY_ERROR_CODES as readonly string[]).includes(value);
}

/** One shared provider as a person's host writes it into pi's models.json, keyed by the person's token. */
export interface GatewayModelsProvider {
	/** The provider's gateway id; the pi provider is `gateway-<id>`. */
	id: string;
	name: string;
	kind: GatewayProviderKind;
	/** The gateway's model proxy for this provider. */
	baseUrl: string;
	/** The person's model-proxy token, never the provider's key. */
	apiKey: string;
	models: string[];
}

/** `PUT /gateway/models` on a person's host: the complete set, replacing every `gateway-*` provider. */
export interface GatewayModelsPush {
	providers: GatewayModelsProvider[];
}

const MAX_PUSHED_PROVIDERS = 64;
const MAX_PUSHED_MODELS = 500;
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

const isText = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max;

/** A `GatewayModelsPush` from an untrusted body, or null when any part of it is malformed. */
export function gatewayModelsPushOf(value: unknown): GatewayModelsPush | null {
	if (typeof value !== "object" || value === null) return null;
	const { providers } = value as { providers?: unknown };
	if (!Array.isArray(providers) || providers.length > MAX_PUSHED_PROVIDERS) return null;
	const parsed: GatewayModelsProvider[] = [];
	for (const entry of providers) {
		if (typeof entry !== "object" || entry === null) return null;
		const { id, name, kind, baseUrl, apiKey, models } = entry as Record<string, unknown>;
		if (typeof id !== "string" || !PROVIDER_ID.test(id)) return null;
		if (!isText(name, 128) || !isGatewayProviderKind(kind) || !isText(apiKey, 512)) return null;
		if (!isText(baseUrl, 2048) || !/^https?:\/\//.test(baseUrl)) return null;
		if (!Array.isArray(models) || models.length > MAX_PUSHED_MODELS) return null;
		if (!models.every((model) => isText(model, 256))) return null;
		parsed.push({ id, name, kind, baseUrl, apiKey, models: models as string[] });
	}
	return { providers: parsed };
}

/** A shared provider's id as the gateway mints it: lowercase letters, digits and dashes. */
export const isGatewayProviderId = (value: unknown): value is string =>
	typeof value === "string" && PROVIDER_ID.test(value);
