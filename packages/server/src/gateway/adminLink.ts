import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	ACCESS_LINK_DEVICE_KEY,
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	type AccessOwnerLink,
	GATEWAY_CLAIM_PATH,
	GATEWAY_JOIN_PATH,
} from "@thinkrail/contracts";
import { logger } from "../log";
import { mintOwnerLink, type PeopleState, readOwnerToken } from "../people";
import { dataDir } from "../persistence";

const log = logger("gateway");
const LINK_URL = "http://localhost/admin-link";
/** The shortest limit of the systems a gateway or its tests run on, its closing zero included. */
const MAX_SOCKET_PATH_BYTES = 103;

/** What `thinkrail claim-link` prints for a team server. */
export interface GatewayAdminLink {
	readonly url: string;
	readonly expiresAt: number;
	readonly kind: AccessOwnerLink["kind"];
}

export const defaultGatewayDir = (): string => join(dataDir(), "gateway");
export const gatewayAccessDir = (dir: string): string => join(dir, "access");
const localDir = (dir: string): string => join(dir, "local");
const localSocket = (dir: string): string => join(localDir(dir), "gateway.sock");

/** The socket for commands of whoever may open the gateway's directory, in a folder only they can enter; undefined where its path is too long for one. */
export function prepareLocalSocket(dir: string): string | undefined {
	const socket = localSocket(dir);
	if (Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES) {
		log.warn("the data directory's path is too long for a socket: claim-link will not work");
		return undefined;
	}
	mkdirSync(localDir(dir), { recursive: true, mode: 0o700 });
	chmodSync(localDir(dir), 0o700);
	return socket;
}

/** The link that makes its opener the gateway's admin, or adds a device for the admin; the token and the key fingerprint ride the fragment. */
export function gatewayLinkUrl(
	origin: string,
	{ kind, token, linkFingerprint }: Pick<AccessOwnerLink, "kind" | "token" | "linkFingerprint">,
): string {
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: token,
		[ACCESS_LINK_FINGERPRINT_KEY]: linkFingerprint,
		...(kind === "join" ? { [ACCESS_LINK_DEVICE_KEY]: "1" } : {}),
	});
	return `${origin}${kind === "claim" ? GATEWAY_CLAIM_PATH : GATEWAY_JOIN_PATH}#${fragment}`;
}

/** Answers a request that came over the local socket: an admin link for the holder of the gateway's owner token, nothing else. */
export function serveAdminLink(req: Request, state: PeopleState, origin: string): Response {
	if (req.method !== "POST" || req.url !== LINK_URL) {
		return new Response("not found", { status: 404 });
	}
	const token = /^Bearer (\S+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
	if (!state.ownerToken.matches(token)) return new Response("forbidden", { status: 403 });
	const link = mintOwnerLink(state);
	log.info(`a one-time admin link was made on this computer (${link.kind})`);
	const answer: GatewayAdminLink = {
		url: gatewayLinkUrl(origin, link),
		expiresAt: link.expiresAt,
		kind: link.kind,
	};
	return Response.json(answer);
}

/** Asks the gateway running on this data dir for an admin link; null when none runs there or its directory is closed to this user. */
export async function requestGatewayAdminLink(
	dir = defaultGatewayDir(),
): Promise<GatewayAdminLink | null> {
	let response: Response;
	try {
		const token = readOwnerToken(gatewayAccessDir(dir), {});
		if (!token) return null;
		response = await fetch(LINK_URL, {
			unix: localSocket(dir),
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
		});
	} catch {
		return null;
	}
	if (!response.ok) throw new Error(`The gateway answered ${response.status}.`);
	return (await response.json()) as GatewayAdminLink;
}
