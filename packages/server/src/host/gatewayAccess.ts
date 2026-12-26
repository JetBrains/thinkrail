import {
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayGuest,
	gatewayModelsPushOf,
	isAccessKey,
} from "@thinkrail/contracts";
import { setGatewayModels } from "../agent";
import { logger } from "../log";
import {
	attributeGateway,
	bindGatewayOwner,
	type GatewayLink,
	GatewayVerifier,
	gatewayGuestOf,
	peopleState,
} from "../people";
import type { RequestAccess } from "./accessAuth";
import type { ListenerKind } from "./listeners";

const log = logger("host");
const MAX_MODELS_BODY_BYTES = 4 * 1024 * 1024;

/** A gateway-spawned host's side of its gateway: the signed principal on the socket, and the models push. */
export interface GatewayAccess {
	/** The signed person, `undefined` when the request carries no gateway principal or came over TCP, null when refused. */
	signedPerson(req: Request, url: URL, via: ListenerKind | undefined): string | null | undefined;
	/** Who a signed request acts as: the owner for the link's person, else the holder of their `gateway:` key. */
	access(personId: string): RequestAccess;
	serveModels(req: Request, personId: string): Promise<Response>;
	/** `GET /gateway/guest`, asked as the owner: whether another gateway person holds a grant here or opened a live invite. */
	serveGuest(req: Request, url: URL, personId: string): Response;
}

const plain = (status: number, text: string): Response =>
	new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export function createGatewayAccess(link: GatewayLink): GatewayAccess {
	const verifier = new GatewayVerifier(link.secret);
	bindGatewayOwner(peopleState(), link);
	return {
		signedPerson(req, url, via) {
			if (via !== "socket") return undefined;
			const header = req.headers.get(GATEWAY_PRINCIPAL_HEADER);
			if (header === null) return undefined;
			return verifier.verify(header, { method: req.method, path: `${url.pathname}${url.search}` });
		},
		access: (personId) => ({
			principal: attributeGateway(peopleState(), link, personId),
			viaGateway: true,
			...(personId === link.personId ? {} : { gatewayGuest: personId }),
		}),
		serveGuest(req, url, personId) {
			if (personId !== link.personId) return plain(403, "forbidden");
			if (req.method !== "GET") return plain(405, "method not allowed");
			const person = url.searchParams.get("person");
			const invite = url.searchParams.get("invite");
			if (!person || person.length > 256 || person === link.personId) {
				return plain(400, "invalid request");
			}
			const answer: GatewayGuest = gatewayGuestOf(
				peopleState(),
				person,
				invite && isAccessKey(invite) ? invite : null,
			);
			return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
		},
		async serveModels(req, personId) {
			if (personId !== link.personId) return plain(403, "forbidden");
			if (req.method !== "PUT") return plain(405, "method not allowed");
			const text = await req.text();
			if (text.length > MAX_MODELS_BODY_BYTES) return plain(413, "too large");
			let body: unknown;
			try {
				body = JSON.parse(text);
			} catch {
				return plain(400, "invalid request");
			}
			const push = gatewayModelsPushOf(body);
			if (!push) return plain(400, "invalid request");
			try {
				await setGatewayModels(push);
			} catch (error) {
				log.warn("could not write the gateway's models", error);
				return plain(500, "could not write models.json");
			}
			return new Response(null, { status: 204 });
		},
	};
}
