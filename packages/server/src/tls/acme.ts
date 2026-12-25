import { createHash, type KeyObject, sign } from "node:crypto";
import { CodedError } from "@thinkrail/shared/codedError";
import type { CertificateIdentifier } from "./identifiers";

export const LETS_ENCRYPT_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory";
export const LETS_ENCRYPT_STAGING_DIRECTORY =
	"https://acme-staging-v02.api.letsencrypt.org/directory";

/** The ACME step that failed, or `rate-limited` for the CA's `rateLimited` problem at any step. */
export type AcmeFailureReason =
	| "directory"
	| "account"
	| "order"
	| "challenge"
	| "finalize"
	| "download"
	| "rate-limited";

export class AcmeError extends CodedError<"TLS_ACME_FAILED"> {
	readonly reason: AcmeFailureReason;
	readonly retryAfterMs: number | undefined;

	constructor(reason: AcmeFailureReason, message: string, retryAfterMs?: number) {
		super("TLS_ACME_FAILED", message);
		this.name = "AcmeError";
		this.reason = reason;
		this.retryAfterMs = retryAfterMs;
	}
}

export type AcmeFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface Http01Responder {
	provide(token: string, keyAuthorization: string): void;
	withdraw(token: string): void;
}

export interface CertificateOrder {
	directoryUrl: string;
	identifiers: readonly CertificateIdentifier[];
	profile?: string;
	csr: Uint8Array;
	http01: Http01Responder;
}

export interface AcmeClient {
	/** Runs one RFC 8555 order to completion and returns the issued PEM chain. */
	obtainCertificate(order: CertificateOrder): Promise<string>;
}

export interface AcmeClientOptions {
	/** The ES256 (P-256) account private key. */
	accountKey: KeyObject;
	fetch?: AcmeFetch;
	sleep?: (ms: number) => Promise<void>;
	maxPolls?: number;
}

const PROBLEM = "urn:ietf:params:acme:error:";
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_MS = 2_000;
const MAX_POLL_MS = 30_000;
const MAX_POLLS = 30;
const TOKEN = /^[A-Za-z0-9_-]+$/;

interface Directory {
	newNonce: string;
	newAccount: string;
	newOrder: string;
	profiles: readonly string[];
}

interface PublicJwk {
	crv: string;
	kty: string;
	x: string;
	y: string;
}

type Json = Record<string, unknown>;

const base64url = (bytes: Uint8Array | string): string => Buffer.from(bytes).toString("base64url");

const isRecord = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value : undefined;

function publicJwk(key: KeyObject): PublicJwk {
	const { crv, kty, x, y } = key.export({ format: "jwk" });
	if (kty !== "EC" || crv !== "P-256" || !x || !y) {
		throw new TypeError("The ACME account key must be a P-256 EC key.");
	}
	return { crv, kty, x, y };
}

export function jwkThumbprint(key: KeyObject): string {
	const { crv, kty, x, y } = publicJwk(key);
	return createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
}

function retryAfterMs(response: Response): number | undefined {
	const header = response.headers.get("retry-after");
	if (header === null) return undefined;
	const seconds = Number(header);
	if (header.trim() !== "" && Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
	const at = Date.parse(header);
	return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

const rateLimited = (response: Response, step: AcmeFailureReason, detail: string): AcmeError =>
	new AcmeError("rate-limited", `ACME ${step} was rate limited: ${detail}`, retryAfterMs(response));

async function problemOf(response: Response): Promise<{ type: string; detail: string }> {
	try {
		const body: unknown = await response.json();
		if (isRecord(body)) return { type: text(body.type) ?? "", detail: text(body.detail) ?? "" };
	} catch {}
	return { type: "", detail: "" };
}

function describe(problem: unknown): string {
	return isRecord(problem) ? (text(problem.detail) ?? text(problem.type) ?? "") : "";
}

export function createAcmeClient(options: AcmeClientOptions): AcmeClient {
	const { accountKey } = options;
	const fetchAcme: AcmeFetch = options.fetch ?? ((url, init) => fetch(url, init));
	const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
	const maxPolls = options.maxPolls ?? MAX_POLLS;
	const jwk = publicJwk(accountKey);
	const thumbprint = jwkThumbprint(accountKey);

	async function send(url: string, init: RequestInit, reason: AcmeFailureReason) {
		try {
			return await fetchAcme(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new AcmeError(reason, `ACME ${reason} request to ${url} failed: ${message}`);
		}
	}

	async function bodyOf(response: Response, reason: AcmeFailureReason): Promise<Json> {
		try {
			const body: unknown = await response.json();
			if (isRecord(body)) return body;
		} catch {}
		throw new AcmeError(
			reason,
			`ACME ${reason} response from ${response.url} is not a JSON object.`,
		);
	}

	async function loadDirectory(url: string): Promise<Directory> {
		const response = await send(url, { method: "GET" }, "directory");
		if (response.status === 429) throw rateLimited(response, "directory", "HTTP 429");
		if (!response.ok)
			throw new AcmeError("directory", `ACME directory answered HTTP ${response.status}.`);
		const body = await bodyOf(response, "directory");
		const newNonce = text(body.newNonce);
		const newAccount = text(body.newAccount);
		const newOrder = text(body.newOrder);
		if (!newNonce || !newAccount || !newOrder) {
			throw new AcmeError("directory", "ACME directory lacks newNonce, newAccount or newOrder.");
		}
		const profiles = isRecord(body.meta) && isRecord(body.meta.profiles) ? body.meta.profiles : {};
		return { newNonce, newAccount, newOrder, profiles: Object.keys(profiles) };
	}

	function openSession(directory: Directory) {
		let nonce: string | null = null;
		let kid: string | null = null;

		async function takeNonce(): Promise<string> {
			const saved = nonce;
			nonce = null;
			if (saved !== null) return saved;
			const response = await send(directory.newNonce, { method: "HEAD" }, "directory");
			if (response.status === 429) throw rateLimited(response, "directory", "HTTP 429");
			const fresh = response.headers.get("replay-nonce");
			if (!response.ok || !fresh) {
				throw new AcmeError(
					"directory",
					`ACME newNonce answered HTTP ${response.status} without a nonce.`,
				);
			}
			return fresh;
		}

		async function post(
			url: string,
			payload: Json | null,
			reason: AcmeFailureReason,
			accept?: string,
		): Promise<Response> {
			for (let attempt = 0; ; attempt++) {
				const header = {
					alg: "ES256",
					nonce: await takeNonce(),
					url,
					...(kid ? { kid } : { jwk }),
				};
				const protectedPart = base64url(JSON.stringify(header));
				const payloadPart = payload === null ? "" : base64url(JSON.stringify(payload));
				const signature = sign("sha256", Buffer.from(`${protectedPart}.${payloadPart}`), {
					key: accountKey,
					dsaEncoding: "ieee-p1363",
				});
				const response = await send(
					url,
					{
						method: "POST",
						headers: {
							"content-type": "application/jose+json",
							...(accept ? { accept } : {}),
						},
						body: JSON.stringify({
							protected: protectedPart,
							payload: payloadPart,
							signature: base64url(signature),
						}),
					},
					reason,
				);
				nonce = response.headers.get("replay-nonce") || null;
				if (response.ok) return response;
				const problem = await problemOf(response);
				if (problem.type === `${PROBLEM}badNonce` && attempt === 0) continue;
				if (problem.type === `${PROBLEM}rateLimited` || response.status === 429) {
					throw rateLimited(response, reason, problem.detail);
				}
				throw new AcmeError(
					reason,
					`ACME ${reason} failed with HTTP ${response.status} ${problem.type}: ${problem.detail}`,
				);
			}
		}

		async function poll(
			url: string,
			reason: AcmeFailureReason,
			waiting: readonly string[],
			done: string,
		): Promise<Json> {
			for (let attempt = 1; ; attempt++) {
				const response = await post(url, null, reason);
				const body = await bodyOf(response, reason);
				if (body.status === done) return body;
				if (typeof body.status !== "string" || !waiting.includes(body.status)) {
					const detail = describe(body.error) || failedChallenge(body);
					throw new AcmeError(reason, `ACME ${reason} ended ${String(body.status)}: ${detail}`);
				}
				if (attempt >= maxPolls) throw new AcmeError(reason, `ACME ${reason} did not settle.`);
				await sleep(Math.min(retryAfterMs(response) ?? DEFAULT_POLL_MS, MAX_POLL_MS));
			}
		}

		return {
			post,
			poll,
			useAccount(url: string) {
				kid = url;
			},
		};
	}

	function failedChallenge(authorization: Json): string {
		const challenges: unknown[] = Array.isArray(authorization.challenges)
			? authorization.challenges
			: [];
		for (const challenge of challenges) {
			if (isRecord(challenge) && challenge.error !== undefined) return describe(challenge.error);
		}
		return "";
	}

	type Session = ReturnType<typeof openSession>;

	async function authorize(session: Session, url: string, http01: Http01Responder): Promise<void> {
		const authorization = await bodyOf(await session.post(url, null, "challenge"), "challenge");
		if (authorization.status === "valid") return;
		if (authorization.status !== "pending") {
			throw new AcmeError("challenge", `ACME authorization is ${String(authorization.status)}.`);
		}
		const challenges: unknown[] = Array.isArray(authorization.challenges)
			? authorization.challenges
			: [];
		const challenge = challenges.find(
			(candidate): candidate is Json => isRecord(candidate) && candidate.type === "http-01",
		);
		const token = text(challenge?.token);
		const challengeUrl = text(challenge?.url);
		if (!token || !challengeUrl || !TOKEN.test(token)) {
			throw new AcmeError("challenge", "ACME authorization offers no usable http-01 challenge.");
		}
		http01.provide(token, `${token}.${thumbprint}`);
		try {
			await session.post(challengeUrl, {}, "challenge");
			await session.poll(url, "challenge", ["pending"], "valid");
		} finally {
			http01.withdraw(token);
		}
	}

	async function obtainCertificate(order: CertificateOrder): Promise<string> {
		const directory = await loadDirectory(order.directoryUrl);
		const session = openSession(directory);
		const account = await session.post(
			directory.newAccount,
			{ termsOfServiceAgreed: true },
			"account",
		);
		const accountUrl = account.headers.get("location");
		if (!accountUrl) throw new AcmeError("account", "ACME newAccount returned no account URL.");
		session.useAccount(accountUrl);

		const profile =
			order.profile !== undefined && directory.profiles.includes(order.profile)
				? { profile: order.profile }
				: {};
		const identifiers = order.identifiers.map(({ type, value }) => ({ type, value }));
		const created = await session.post(directory.newOrder, { identifiers, ...profile }, "order");
		const orderUrl = created.headers.get("location");
		const initial = await bodyOf(created, "order");
		const finalizeUrl = text(initial.finalize);
		const listed: unknown[] = Array.isArray(initial.authorizations) ? initial.authorizations : [];
		const authorizations = listed.filter((url): url is string => typeof url === "string");
		if (!orderUrl || !finalizeUrl || authorizations.length !== listed.length) {
			throw new AcmeError("order", "ACME newOrder returned a malformed order.");
		}
		for (const url of authorizations) await authorize(session, url, order.http01);

		await session.poll(orderUrl, "order", ["pending"], "ready");
		await session.post(finalizeUrl, { csr: base64url(order.csr) }, "finalize");
		const issued = await session.poll(orderUrl, "finalize", ["ready", "processing"], "valid");
		const certificateUrl = text(issued.certificate);
		if (!certificateUrl)
			throw new AcmeError("finalize", "ACME order is valid without a certificate URL.");

		const download = await session.post(
			certificateUrl,
			null,
			"download",
			"application/pem-certificate-chain",
		);
		const chain = await download.text();
		if (!chain.includes("-----BEGIN CERTIFICATE-----")) {
			throw new AcmeError("download", "ACME certificate download is not a PEM chain.");
		}
		return chain;
	}

	return { obtainCertificate };
}
