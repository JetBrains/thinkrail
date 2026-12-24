import { GATEWAY_LLM_ROUTE, type GatewayProviderKind } from "@thinkrail/contracts";
import { logger } from "../log";
import type { PeopleState } from "../people";
import type { GatewayStore } from "./store";
import { UsageMeter } from "./usage";

const log = logger("gateway");

/** The one path per kind that pi runs a shared model through. */
const INFERENCE_PATH: { readonly [K in GatewayProviderKind]: string } = {
	anthropic: "/v1/messages",
	"openai-compatible": "/chat/completions",
};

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
	"content-type",
	"content-encoding",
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

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function parseBody(raw: string): Json | null {
	try {
		const body: unknown = JSON.parse(raw);
		return isObject(body) ? body : null;
	} catch {
		return null;
	}
}

/** Every model a request names: its own, those the provider may fall back to, and one a tool runs. */
function namedModels(body: Json): unknown[] {
	const named = (value: unknown): unknown[] =>
		[value ?? []].flat().map((entry: unknown) => (isObject(entry) ? entry.model : entry));
	return [
		body.model,
		...named(body.models),
		...named(body.fallbacks),
		...named(body.tools).filter((model) => model !== undefined),
	];
}

const MODEL_KEYS = ["model", "models", "fallbacks", "tools"];

/** Whether an object spells a key that names a model in another case, which some providers read as that key. */
const misspelled = (value: unknown): boolean =>
	isObject(value) &&
	Object.keys(value).some(
		(key) => MODEL_KEYS.includes(key.toLowerCase()) && !MODEL_KEYS.includes(key),
	);

const hasMisspelledKey = (body: Json): boolean =>
	[body, body.models, body.fallbacks, body.tools].flat().some(misspelled);

const allShared = (shared: readonly string[], named: readonly unknown[]): boolean =>
	shared.length === 0 ||
	named.every((model) => typeof model === "string" && shared.includes(model));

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

/** `/llm/<provider>/…`: a person's token in for a model the admin shared, the admin's key out, usage recorded per person. */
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
		const path = INFERENCE_PATH[upstream.kind];
		if (req.method !== "POST" || slash === -1 || rest.slice(slash) !== path) {
			return refuse(404, "not_found_error", "This gateway only runs the shared models.");
		}
		const body = parseBody(await req.text());
		if (!body) return refuse(400, "invalid_request_error", "The request is not a JSON object.");
		if (hasMisspelledKey(body)) {
			return refuse(400, "invalid_request_error", "The request spells a model field wrongly.");
		}
		if (!allShared(upstream.models, namedModels(body))) {
			return refuse(403, "permission_error", "This model is not shared on this gateway.");
		}
		const headers = new Headers({ "content-type": "application/json" });
		for (const [name, value] of req.headers) {
			if (!DROPPED_REQUEST_HEADERS.has(name)) headers.set(name, value);
		}
		if (upstream.kind === "anthropic") headers.set("x-api-key", upstream.apiKey);
		else headers.set("authorization", `Bearer ${upstream.apiKey}`);
		let answer: Response;
		try {
			answer = await fetch(`${upstream.baseUrl}${path}${url.search}`, {
				method: "POST",
				headers,
				body: JSON.stringify(body),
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
