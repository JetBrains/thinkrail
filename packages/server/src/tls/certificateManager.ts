import { createHash, createPrivateKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { logger } from "../log";
import { type AcmeClient, AcmeError, type Http01Responder, LETS_ENCRYPT_DIRECTORY } from "./acme";
import { createCsr } from "./csr";
import { type CertificateIdentifier, normalizeIdentifiers } from "./identifiers";
import type { StoredCertificate, TlsStore } from "./store";

const log = logger("tls");

const CHECK_INTERVAL_MS = 60 * 60_000;
const CHECK_JITTER = 0.1;
const MIN_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const MAX_DATE_MS = 8.64e15;
const CHALLENGE_PATH = "/.well-known/acme-challenge/";

/** Let's Encrypt issues IP-address certificates only under this profile. */
export const SHORTLIVED_PROFILE = "shortlived";

export interface ServedCertificate {
	cert: string;
	key: string;
	/** Epoch milliseconds. */
	notAfter: number;
}

/** Runs `task` once after `delayMs`; the returned function cancels it. */
export type Schedule = (task: () => void, delayMs: number) => () => void;

export interface CertificateManagerOptions {
	identifiers: readonly CertificateIdentifier[];
	directoryUrl: string;
	profile?: string;
	store: TlsStore;
	acme: AcmeClient;
	/** `start()` waits out the backoff until a first certificate instead of rejecting: for a process that would be started again at once. */
	waitForFirst?: boolean;
	now?: () => number;
	schedule?: Schedule;
	random?: () => number;
}

export interface CertificateManager {
	start(): Promise<ServedCertificate | null>;
	current(): ServedCertificate | null;
	onChange(listener: (certificate: ServedCertificate) => void): () => void;
	http01Handler(request: Request): Response | null;
	stop(): void;
}

interface Held extends StoredCertificate {
	notBefore: number;
	notAfter: number;
}

const scheduleTimeout: Schedule = (task, delayMs) => {
	const timer = setTimeout(task, delayMs);
	timer.unref();
	return () => clearTimeout(timer);
};

function covers(certificate: X509Certificate, { type, value }: CertificateIdentifier): boolean {
	if (type === "ip") return certificate.checkIP(value) !== undefined;
	return (
		certificate.checkHost(value, {
			subject: "never",
			wildcards: false,
			partialWildcards: false,
		}) !== undefined
	);
}

function hold(
	stored: StoredCertificate,
	identifiers: readonly CertificateIdentifier[],
): Held | null {
	try {
		const certificate = new X509Certificate(stored.cert);
		if (!certificate.checkPrivateKey(createPrivateKey(stored.key))) return null;
		if (!identifiers.every((identifier) => covers(certificate, identifier))) return null;
		return {
			...stored,
			notBefore: certificate.validFromDate.getTime(),
			notAfter: certificate.validToDate.getTime(),
		};
	} catch {
		return null;
	}
}

function certificateName(
	identifiers: readonly CertificateIdentifier[],
	directoryUrl: string,
): string {
	const stem = (identifiers[0]?.value ?? "certificate").replace(/[^a-z0-9.-]/gi, "_");
	if (directoryUrl === LETS_ENCRYPT_DIRECTORY) return stem;
	return `${stem}.${createHash("sha256").update(directoryUrl).digest("hex").slice(0, 8)}`;
}

const renewalTime = ({ notBefore, notAfter }: Held): number =>
	notAfter - (notAfter - notBefore) / 3;

export function createCertificateManager(options: CertificateManagerOptions): CertificateManager {
	const identifiers = normalizeIdentifiers(options.identifiers);
	const { directoryUrl, store, acme } = options;
	const now = options.now ?? Date.now;
	const schedule = options.schedule ?? scheduleTimeout;
	const random = options.random ?? Math.random;
	const profile =
		options.profile ??
		(identifiers.some((identifier) => identifier.type === "ip") ? SHORTLIVED_PROFILE : undefined);
	const name = certificateName(identifiers, directoryUrl);
	const challenges = new Map<string, string>();
	const listeners = new Set<(certificate: ServedCertificate) => void>();
	const http01: Http01Responder = {
		provide: (token, keyAuthorization) => challenges.set(token, keyAuthorization),
		withdraw: (token) => challenges.delete(token),
	};
	let held: Held | null = null;
	let failures = 0;
	let retryAt = 0;
	let endWait: (() => void) | null = null;
	let cancelNext: (() => void) | null = null;
	let stopped = false;

	const served = (): ServedCertificate | null =>
		held && { cert: held.cert, key: held.key, notAfter: held.notAfter };

	function replace(next: Held): void {
		held = next;
		endWait?.();
		const certificate = { cert: next.cert, key: next.key, notAfter: next.notAfter };
		for (const listener of listeners) {
			try {
				listener(certificate);
			} catch (error) {
				log.error("A certificate change listener failed.", error);
			}
		}
	}

	function plan(delayMs: number): void {
		cancelNext?.();
		cancelNext = null;
		if (stopped) return;
		const step = Math.min(delayMs, MAX_TIMEOUT_MS);
		cancelNext = schedule(() => {
			cancelNext = null;
			if (delayMs > step) {
				plan(delayMs - step);
				return;
			}
			check().catch((error: unknown) => {
				log.warn(`Certificate request failed; ${nextTry()}.`, error);
			});
		}, step);
	}

	const nextTry = (): string => `trying again after ${new Date(retryAt).toISOString()}`;

	const checkDelay = (): number =>
		Math.round(CHECK_INTERVAL_MS * (1 - CHECK_JITTER + 2 * CHECK_JITTER * random()));

	function backoffDelay(error: unknown): number {
		const retryAfter = error instanceof AcmeError ? (error.retryAfterMs ?? 0) : 0;
		const doubled = MIN_BACKOFF_MS * 2 ** Math.min(failures - 1, 16);
		return Math.max(Math.min(doubled, MAX_BACKOFF_MS), retryAfter);
	}

	async function renew(): Promise<void> {
		const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
		const cert = await acme.obtainCertificate({
			directoryUrl,
			identifiers,
			...(profile === undefined ? {} : { profile }),
			csr: createCsr(identifiers, keys),
			http01,
		});
		const issued = { cert, key: String(keys.privateKey.export({ type: "pkcs8", format: "pem" })) };
		const next = hold(issued, identifiers);
		if (!next) {
			throw new AcmeError(
				"download",
				"The issued certificate does not match its key and identifiers.",
			);
		}
		replace(next);
		try {
			store.writeCertificate(name, issued);
		} catch (error) {
			log.error("Could not store the new certificate; serving it from memory.", error);
		}
		log.info(
			`Obtained a certificate for ${name} valid until ${new Date(next.notAfter).toISOString()}.`,
		);
	}

	async function check(): Promise<void> {
		if (held && now() < renewalTime(held)) {
			plan(checkDelay());
			return;
		}
		try {
			await renew();
		} catch (error) {
			failures += 1;
			const delay = backoffDelay(error);
			retryAt = Math.min(now() + delay, MAX_DATE_MS);
			plan(delay);
			throw error;
		}
		failures = 0;
		plan(checkDelay());
	}

	return {
		async start() {
			stopped = false;
			const stored = store.readCertificate(name);
			const loaded = stored && hold(stored, identifiers);
			if (loaded) replace(loaded);
			else if (stored)
				log.info(`The stored certificate ${name} no longer fits; obtaining a new one.`);
			try {
				await check();
			} catch (error) {
				if (held) {
					log.warn("Certificate renewal failed; serving the stored certificate.", error);
				} else if (options.waitForFirst && !stopped) {
					log.warn(`Could not get a first certificate; ${nextTry()}.`, error);
					await new Promise<void>((resolve) => {
						endWait = resolve;
					});
				} else throw error;
			}
			return served();
		},
		current: served,
		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		http01Handler(request) {
			const { pathname } = new URL(request.url);
			if (!pathname.startsWith(CHALLENGE_PATH)) return null;
			const keyAuthorization = challenges.get(pathname.slice(CHALLENGE_PATH.length));
			if (
				keyAuthorization === undefined ||
				(request.method !== "GET" && request.method !== "HEAD")
			) {
				return new Response("Not found", { status: 404 });
			}
			return new Response(keyAuthorization, {
				headers: { "content-type": "application/octet-stream" },
			});
		},
		stop() {
			stopped = true;
			endWait?.();
			cancelNext?.();
			cancelNext = null;
		},
	};
}
