import { GATEWAY_LLM_ROUTE } from "@thinkrail/contracts";
import { logger } from "../log";
import type { PeopleState } from "../people";
import type { GatewayStore } from "./store";
import { UsageMeter } from "./usage";

const log = logger("gateway");

/** Never forwarded upstream: hop-by-hop headers, the person's own credentials and anything naming the gateway. */
const DROPPED_REQUEST_HEADERS = new Set([
	"host",
	"connection",
	"keep-alive",
	"transfer-encoding",
	"te",
	"trailer",
	"upgrade",
	"proxy-authorization",
	"proxy-connection",
	"authorization",
	"x-api-key",
	"cookie",
	"content-length",
	"accept-encoding",
	"forwarded",
	"x-forwarded-for",
	"x-forwarded-host",
	"x-forwarded-proto",
]);
const DROPPED_RESPONSE_HEADERS = new Set([
	"connection",
	"keep-alive",
	"transfer-encoding",
	"trailer",
	"upgrade",
	"content-encoding",
	"content-length",
	"set-cookie",
]);

export interface ModelProxyOptions {
	readonly store: GatewayStore;
	readonly people: () => PeopleState;
}

function refuse(status: number, type: string, message: string): Response {
	return Response.json({ type: "error", error: { type, message } }, { status });
}

function tokenOf(headers: Headers): string | null {
	const key = headers.get("x-api-key")?.trim();
	if (key) return key;
	const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "");
	return bearer?.[1] ?? null;
}

/** The upstream body, passed through untouched while its usage is read off it; recorded once it ends. */
function metered(body: ReadableStream<Uint8Array>, meter: UsageMeter, done: () => void) {
	const reader = body.getReader();
	let recorded = false;
	const record = () => {
		if (recorded) return;
		recorded = true;
		done();
	};
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { value, done: ended } = await reader.read();
				if (ended) {
					record();
					controller.close();
					return;
				}
				meter.feed(value);
				controller.enqueue(value);
			} catch (error) {
				record();
				controller.error(error);
			}
		},
		async cancel(reason) {
			record();
			await reader.cancel(reason);
		},
	});
}

/** `/llm/<provider>/…`: a person's token in, the admin's key out, usage recorded per person. */
export function createModelProxy({
	store,
	people,
}: ModelProxyOptions): (req: Request, url: URL) => Promise<Response> {
	return async (req, url) => {
		const rest = url.pathname.slice(GATEWAY_LLM_ROUTE.length);
		const slash = rest.indexOf("/");
		const providerId = slash === -1 ? rest : rest.slice(0, slash);
		const upstream = store.upstream(providerId);
		if (!upstream) return refuse(404, "not_found_error", "This shared provider does not exist.");
		const token = tokenOf(req.headers);
		const personId = token ? store.personOfToken(token) : null;
		if (!personId || !people().store.person(personId)) {
			return refuse(401, "authentication_error", "This gateway token is unknown or revoked.");
		}
		const headers = new Headers();
		for (const [name, value] of req.headers) {
			if (!DROPPED_REQUEST_HEADERS.has(name)) headers.set(name, value);
		}
		if (upstream.kind === "anthropic") headers.set("x-api-key", upstream.apiKey);
		else headers.set("authorization", `Bearer ${upstream.apiKey}`);
		const target = `${upstream.baseUrl}${slash === -1 ? "" : rest.slice(slash)}${url.search}`;
		const hasBody = req.method !== "GET" && req.method !== "HEAD";
		let answer: Response;
		try {
			answer = await fetch(target, {
				method: req.method,
				headers,
				...(hasBody ? { body: await req.arrayBuffer() } : {}),
				redirect: "manual",
				signal: req.signal,
			});
		} catch (error) {
			log.warn(`shared provider ${providerId} could not be reached`, error);
			return refuse(502, "api_error", "The gateway could not reach the shared provider.");
		}
		const responseHeaders = new Headers();
		for (const [name, value] of answer.headers) {
			if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders.set(name, value);
		}
		const meter = new UsageMeter(answer.headers.get("content-type"));
		const record = () => store.recordUsage(personId, providerId, meter.finish());
		if (!answer.body) record();
		return new Response(answer.body ? metered(answer.body, meter, record) : null, {
			status: answer.status,
			statusText: answer.statusText,
			headers: responseHeaders,
		});
	};
}
