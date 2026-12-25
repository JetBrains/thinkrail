import {
	createPublicKey,
	generateKeyPairSync,
	type KeyObject,
	randomBytes,
	sign,
	verify,
} from "node:crypto";
import { jwkThumbprint } from "./acme";
import { OIDS, subjectAltNames } from "./csr";
import {
	bitString,
	booleanTrue,
	contextConstructed,
	integer,
	octetString,
	oid,
	sequence,
	setOf,
	tlv,
	utf8String,
} from "./der";
import { type CertificateIdentifier, canonicalIp } from "./identifiers";

export interface DerNode {
	tag: number;
	raw: Uint8Array;
	content: Uint8Array;
	children: DerNode[];
}

function readNode(bytes: Uint8Array, start: number): DerNode {
	const tag = bytes[start];
	const first = bytes[start + 1];
	if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) {
		throw new Error(`DER: truncated or multi-byte tag at ${start}`);
	}
	let offset = start + 2;
	let length = first;
	if (first & 0x80) {
		const count = first & 0x7f;
		if (count === 0 || count > 4) throw new Error(`DER: unsupported length at ${start}`);
		length = 0;
		for (let index = 0; index < count; index++) length = length * 256 + (bytes[offset++] ?? 0);
		if (length < 0x80 || bytes[start + 2] === 0)
			throw new Error(`DER: non-minimal length at ${start}`);
	}
	const end = offset + length;
	if (end > bytes.length) throw new Error(`DER: element at ${start} overruns its parent`);
	const content = bytes.subarray(offset, end);
	const children: DerNode[] = [];
	if (tag & 0x20) {
		for (let position = 0; position < content.length; ) {
			const child = readNode(content, position);
			children.push(child);
			position += child.raw.length;
		}
	}
	return { tag, raw: bytes.subarray(start, end), content, children };
}

/** A strict DER reader (definite, minimal lengths; no trailing bytes) for tests. */
export function readDer(bytes: Uint8Array): DerNode {
	const node = readNode(bytes, 0);
	if (node.raw.length !== bytes.length) throw new Error("DER: trailing bytes");
	return node;
}

export function decodeOid(content: Uint8Array): string {
	const arcs: number[] = [];
	let value = 0;
	for (const byte of content) {
		value = value * 128 + (byte & 0x7f);
		if (byte & 0x80) continue;
		if (arcs.length > 0) arcs.push(value);
		else {
			const first = Math.min(Math.floor(value / 40), 2);
			arcs.push(first, value - first * 40);
		}
		value = 0;
	}
	return arcs.join(".");
}

function child(node: DerNode | undefined, index: number): DerNode {
	const found = node?.children[index];
	if (!found) throw new Error(`DER: missing child ${index}`);
	return found;
}

function identifierOf(name: DerNode): CertificateIdentifier {
	if (name.tag === 0x82) return { type: "dns", value: new TextDecoder().decode(name.content) };
	if (name.tag !== 0x87) throw new Error(`unexpected GeneralName tag ${name.tag}`);
	const bytes = [...name.content];
	if (bytes.length === 4) return { type: "ip", value: bytes.join(".") };
	const groups: string[] = [];
	for (let index = 0; index < 16; index += 2) {
		groups.push((((bytes[index] ?? 0) << 8) | (bytes[index + 1] ?? 0)).toString(16));
	}
	return { type: "ip", value: canonicalIp(groups.join(":")) ?? "" };
}

export interface ParsedCsr {
	version: number;
	commonName: string | null;
	spki: Uint8Array;
	identifiers: CertificateIdentifier[];
	extensionRequestOid: string;
	signatureAlgorithm: string;
	signatureValid: boolean;
}

/** Parses a PKCS#10 request with `readDer` and checks its signature against its own key. */
export function parseCsr(der: Uint8Array): ParsedCsr {
	const root = readDer(der);
	const info = child(root, 0);
	const subject = child(info, 1);
	const spki = child(info, 2);
	const attributes = child(info, 3);
	if (attributes.tag !== 0xa0) throw new Error("CSR: attributes are not [0]");
	const attribute = child(attributes, 0);
	const extension = child(child(child(attribute, 1), 0), 0);
	if (decodeOid(child(extension, 0).content) !== OIDS.subjectAltName)
		throw new Error("CSR: no SAN");
	const names = readDer(child(extension, 1).content);
	const commonName = subject.children.length
		? new TextDecoder().decode(child(child(child(subject, 0), 0), 1).content)
		: null;
	const publicKey = createPublicKey({ key: Buffer.from(spki.raw), format: "der", type: "spki" });
	const signature = child(root, 2).content.subarray(1);
	return {
		version: child(info, 0).content[0] ?? -1,
		commonName,
		spki: spki.raw,
		identifiers: names.children.map(identifierOf),
		extensionRequestOid: decodeOid(child(attribute, 0).content),
		signatureAlgorithm: decodeOid(child(child(root, 1), 0).content),
		signatureValid: verify("sha256", info.raw, publicKey, signature),
	};
}

function utcTime(ms: number): Uint8Array {
	const date = new Date(ms);
	const parts = [
		date.getUTCFullYear() % 100,
		date.getUTCMonth() + 1,
		date.getUTCDate(),
		date.getUTCHours(),
		date.getUTCMinutes(),
		date.getUTCSeconds(),
	];
	return tlv(
		0x17,
		new TextEncoder().encode(`${parts.map((part) => String(part).padStart(2, "0")).join("")}Z`),
	);
}

function toPem(der: Uint8Array): string {
	const lines =
		Buffer.from(der)
			.toString("base64")
			.match(/.{1,64}/g) ?? [];
	return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}

const { privateKey: caKey, publicKey: caPublicKey } = generateKeyPairSync("ec", {
	namedCurve: "P-256",
});
const caName = sequence(setOf(sequence(oid(OIDS.commonName), utf8String("Fake ACME CA"))));
const spkiOf = (publicKey: KeyObject): Uint8Array =>
	new Uint8Array(publicKey.export({ type: "spki", format: "der" }));

function certificate(
	spki: Uint8Array,
	subject: Uint8Array,
	notBefore: number,
	notAfter: number,
	extensions: readonly Uint8Array[],
): string {
	const tbs = sequence(
		contextConstructed(0, integer(2)),
		integer(new Uint8Array(randomBytes(16))),
		sequence(oid(OIDS.ecdsaWithSha256)),
		caName,
		sequence(utcTime(notBefore), utcTime(notAfter)),
		subject,
		spki,
		...(extensions.length ? [contextConstructed(3, sequence(...extensions))] : []),
	);
	const signature = sign("sha256", tbs, { key: caKey, dsaEncoding: "der" });
	return toPem(
		sequence(tbs, sequence(oid(OIDS.ecdsaWithSha256)), bitString(new Uint8Array(signature))),
	);
}

const caCertificate = certificate(
	spkiOf(caPublicKey),
	caName,
	Date.UTC(2020, 0, 1),
	Date.UTC(2049, 0, 1),
	[],
);

export interface TestCertificateRequest {
	publicKey: KeyObject | Uint8Array;
	identifiers: readonly CertificateIdentifier[];
	notBefore: number;
	notAfter: number;
}

/** A PEM chain (leaf, then the fake CA) as an ACME CA would return it. Times use whole seconds. */
export function issueTestCertificate(request: TestCertificateRequest): string {
	const spki =
		request.publicKey instanceof Uint8Array ? request.publicKey : spkiOf(request.publicKey);
	const san = sequence(
		oid(OIDS.subjectAltName),
		booleanTrue(),
		octetString(subjectAltNames(request.identifiers)),
	);
	return certificate(spki, sequence(), request.notBefore, request.notAfter, [san]) + caCertificate;
}

type Endpoint = "new-account" | "new-order" | "authz" | "challenge" | "order" | "finalize" | "cert";

export interface FakeProblem {
	status: number;
	type: string;
	detail?: string;
	retryAfter?: string;
}

export interface FakeAcmeOptions {
	/** Profile names the directory lists in `meta.profiles`; none lists no `meta`. */
	profiles?: readonly string[];
	validityMs?: number;
	now?: () => number;
	/** Polls answered `pending` / `processing` before an authorization or order settles. */
	pendingPolls?: number;
	/** The CA's http-01 fetch of a token from the identifier's port 80. */
	fetchChallenge: (token: string, identifier: CertificateIdentifier) => Promise<string | null>;
	/** Answers `directory` and `new-nonce`, which nobody signs, with 429 and this `Retry-After`. */
	limitUnsigned?: (path: "directory" | "new-nonce") => string | null;
	/** A problem to answer instead of handling a (validly signed) request. */
	fail?: (endpoint: Endpoint) => FakeProblem | null;
}

export interface FakeOrder {
	identifiers: CertificateIdentifier[];
	profile: string | undefined;
}

export interface FakeAcme {
	directoryUrl: string;
	orders: FakeOrder[];
	/** Signed requests in arrival order, by endpoint. */
	requests: Endpoint[];
	stop(): Promise<void>;
}

interface AuthorizationState {
	identifier: CertificateIdentifier;
	token: string;
	status: "pending" | "valid" | "invalid";
	settled: "valid" | "invalid" | null;
	polls: number;
	accountThumbprint: string;
}

interface OrderState extends FakeOrder {
	status: "pending" | "ready" | "processing" | "valid" | "invalid";
	authorizations: number[];
	polls: number;
	certificate: string | null;
}

const text = (value: string): string => Buffer.from(value, "base64url").toString("utf8");
const identifierKey = (list: readonly CertificateIdentifier[]): string =>
	list
		.map(({ type, value }) => `${type}:${value}`)
		.sort()
		.join(",");

/** An in-test RFC 8555 CA on `Bun.serve`: JWS and nonce checks, profiles, http-01, finalize, PEM chain. */
export function startFakeAcme(options: FakeAcmeOptions): FakeAcme {
	const now = options.now ?? Date.now;
	const validityMs = options.validityMs ?? 160 * 60 * 60_000;
	const pendingPolls = options.pendingPolls ?? 1;
	const nonces = new Set<string>();
	const accounts = new Map<string, KeyObject>();
	const accountByThumbprint = new Map<string, string>();
	const orders: OrderState[] = [];
	const placed: FakeOrder[] = [];
	const authorizations: AuthorizationState[] = [];
	const requests: Endpoint[] = [];
	let base = "";

	const nonce = (): string => {
		const value = randomBytes(12).toString("base64url");
		nonces.add(value);
		return value;
	};
	const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
		Response.json(body, { status, headers: { "replay-nonce": nonce(), ...headers } });
	const problem = ({ status, type, detail = type, retryAfter }: FakeProblem): Response =>
		new Response(JSON.stringify({ type: `urn:ietf:params:acme:error:${type}`, detail, status }), {
			status,
			headers: {
				"content-type": "application/problem+json",
				"replay-nonce": nonce(),
				...(retryAfter ? { "retry-after": retryAfter } : {}),
			},
		});

	const authorizationBody = (id: number, state: AuthorizationState) => ({
		status: state.status,
		identifier: state.identifier,
		challenges: [
			{ type: "dns-01", url: `${base}/chall/${id}/dns`, token: "unused", status: "pending" },
			{
				type: "http-01",
				url: `${base}/chall/${id}`,
				token: state.token,
				status:
					state.status === "pending" ? (state.settled ? "processing" : "pending") : state.status,
				...(state.status === "invalid"
					? {
							error: {
								type: "urn:ietf:params:acme:error:unauthorized",
								detail: "key authorization mismatch",
							},
						}
					: {}),
			},
		],
	});

	const orderBody = (id: number, state: OrderState) => ({
		status: state.status,
		identifiers: state.identifiers,
		...(state.profile ? { profile: state.profile } : {}),
		authorizations: state.authorizations.map((authorization) => `${base}/authz/${authorization}`),
		finalize: `${base}/finalize/${id}`,
		...(state.status === "valid" ? { certificate: `${base}/cert/${id}` } : {}),
	});

	function advance(state: OrderState): void {
		const states = state.authorizations.map((id) => authorizations[id]);
		if (state.status === "pending") {
			if (states.some((authorization) => authorization?.status === "invalid"))
				state.status = "invalid";
			else if (states.every((authorization) => authorization?.status === "valid"))
				state.status = "ready";
		} else if (state.status === "processing") {
			if (state.polls > 0) state.polls -= 1;
			else state.status = "valid";
		}
	}

	async function signed(request: Request, endpoint: Endpoint) {
		const jws = (await request.json()) as { protected: string; payload: string; signature: string };
		const header = JSON.parse(text(jws.protected)) as {
			alg?: string;
			nonce?: string;
			url?: string;
			jwk?: JsonWebKey;
			kid?: string;
		};
		if (header.alg !== "ES256") return problem({ status: 400, type: "badSignatureAlgorithm" });
		if (!header.nonce || !nonces.delete(header.nonce))
			return problem({ status: 400, type: "badNonce" });
		if (header.url !== request.url)
			return problem({ status: 401, type: "unauthorized", detail: "url mismatch" });
		const wantsJwk = endpoint === "new-account";
		if (wantsJwk ? !header.jwk || header.kid : !header.kid || header.jwk) {
			return problem({ status: 400, type: "malformed", detail: "jwk/kid misuse" });
		}
		const key = header.jwk
			? createPublicKey({ key: header.jwk, format: "jwk" })
			: accounts.get(header.kid ?? "");
		if (!key) return problem({ status: 400, type: "accountDoesNotExist" });
		const ok = verify(
			"sha256",
			Buffer.from(`${jws.protected}.${jws.payload}`),
			{ key, dsaEncoding: "ieee-p1363" },
			Buffer.from(jws.signature, "base64url"),
		);
		if (!ok) return problem({ status: 403, type: "unauthorized", detail: "bad signature" });
		requests.push(endpoint);
		const failure = options.fail?.(endpoint);
		if (failure) return problem(failure);
		const payload: unknown = jws.payload === "" ? null : JSON.parse(text(jws.payload));
		return { payload: payload as Record<string, unknown> | null, key, kid: header.kid ?? "" };
	}

	async function handle(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		if (path === "/directory" || path === "/new-nonce") {
			const retryAfter = options.limitUnsigned?.(path === "/directory" ? "directory" : "new-nonce");
			if (retryAfter) {
				return new Response(null, { status: 429, headers: { "retry-after": retryAfter } });
			}
		}
		if (path === "/directory") {
			return Response.json({
				newNonce: `${base}/new-nonce`,
				newAccount: `${base}/new-account`,
				newOrder: `${base}/new-order`,
				...(options.profiles
					? { meta: { profiles: Object.fromEntries(options.profiles.map((name) => [name, name])) } }
					: {}),
			});
		}
		if (path === "/new-nonce") return new Response(null, { headers: { "replay-nonce": nonce() } });
		const [, route = "", rawId = "", extra] = path.split("/");
		const id = Number(rawId);
		const endpoint = route === "chall" ? "challenge" : (route as Endpoint);
		const verified = await signed(request, endpoint);
		if (verified instanceof Response) return verified;
		const { payload, key } = verified;

		if (endpoint === "new-account") {
			if (payload?.termsOfServiceAgreed !== true)
				return problem({ status: 400, type: "malformed" });
			const thumbprint = jwkThumbprint(key);
			const existing = accountByThumbprint.get(thumbprint);
			const kid = existing ?? `${base}/acct/${accounts.size + 1}`;
			accounts.set(kid, key);
			accountByThumbprint.set(thumbprint, kid);
			return reply({ status: "valid" }, existing ? 200 : 201, { location: kid });
		}
		if (endpoint === "new-order") {
			const identifiers = (payload?.identifiers ?? []) as CertificateIdentifier[];
			const profile = typeof payload?.profile === "string" ? payload.profile : undefined;
			if (profile !== undefined && !options.profiles?.includes(profile)) {
				return problem({ status: 400, type: "invalidProfile" });
			}
			const state: OrderState = {
				identifiers,
				profile,
				status: "pending",
				polls: 0,
				certificate: null,
				authorizations: identifiers.map((identifier) => {
					authorizations.push({
						identifier,
						token: randomBytes(16).toString("base64url"),
						status: "pending",
						settled: null,
						polls: 0,
						accountThumbprint: jwkThumbprint(key),
					});
					return authorizations.length - 1;
				}),
			};
			orders.push(state);
			placed.push({ identifiers, profile });
			return reply(orderBody(orders.length - 1, state), 201, {
				location: `${base}/order/${orders.length - 1}`,
			});
		}
		if (endpoint === "authz" || endpoint === "challenge") {
			const state = authorizations[id];
			if (!state || extra === "dns") return problem({ status: 404, type: "malformed" });
			if (endpoint === "challenge" && state.settled === null) {
				const answer = await options.fetchChallenge(state.token, state.identifier);
				state.settled =
					answer === `${state.token}.${state.accountThumbprint}` ? "valid" : "invalid";
				state.polls = pendingPolls;
			} else if (endpoint === "authz" && state.settled !== null && state.status === "pending") {
				if (state.polls > 0) state.polls -= 1;
				else state.status = state.settled;
			}
			const body = authorizationBody(id, state);
			return endpoint === "authz"
				? reply(body, 200, state.status === "pending" ? { "retry-after": "1" } : {})
				: reply(body.challenges[1]);
		}
		const order = orders[id];
		if (!order) return problem({ status: 404, type: "malformed" });
		if (endpoint === "order") {
			advance(order);
			return reply(
				orderBody(id, order),
				200,
				order.status === "processing" ? { "retry-after": "1" } : {},
			);
		}
		if (endpoint === "finalize") {
			if (order.status !== "ready") return problem({ status: 403, type: "orderNotReady" });
			const csr = parseCsr(Buffer.from(String(payload?.csr ?? ""), "base64url"));
			if (
				!csr.signatureValid ||
				identifierKey(csr.identifiers) !== identifierKey(order.identifiers)
			) {
				return problem({ status: 400, type: "badCSR" });
			}
			order.certificate = issueTestCertificate({
				publicKey: csr.spki,
				identifiers: order.identifiers,
				notBefore: Math.floor(now() / 1000) * 1000,
				notAfter: Math.floor((now() + validityMs) / 1000) * 1000,
			});
			order.status = "processing";
			order.polls = pendingPolls;
			return reply(orderBody(id, order));
		}
		if (endpoint === "cert" && order.certificate) {
			return new Response(order.certificate, {
				headers: { "content-type": "application/pem-certificate-chain", "replay-nonce": nonce() },
			});
		}
		return problem({ status: 404, type: "malformed" });
	}

	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
	base = `http://127.0.0.1:${server.port}`;
	return {
		directoryUrl: `${base}/directory`,
		orders: placed,
		requests,
		stop: () => server.stop(true),
	};
}
