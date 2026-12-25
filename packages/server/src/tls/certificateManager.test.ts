import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeLoggedErrors, setLogLevel } from "../log";
import {
	type AcmeClient,
	AcmeError,
	type CertificateOrder,
	createAcmeClient,
	LETS_ENCRYPT_DIRECTORY,
	LETS_ENCRYPT_STAGING_DIRECTORY,
} from "./acme";
import {
	type CertificateManagerOptions,
	createCertificateManager,
	type ServedCertificate,
} from "./certificateManager";
import type { CertificateIdentifier } from "./identifiers";
import { createTlsStore, type TlsStore } from "./store";
import { type FakeAcme, issueTestCertificate, parseCsr, startFakeAcme } from "./testAcme";

const HOUR = 60 * 60_000;
const MINUTE = 60_000;
const T0 = Date.UTC(2030, 0, 1);
const VALIDITY = 160 * HOUR;
const IP: CertificateIdentifier[] = [{ type: "ip", value: "203.0.113.20" }];

beforeAll(() => setLogLevel("error"));
afterAll(() => setLogLevel("info"));

let dir: string;
let store: TlsStore;
const cleanups: (() => unknown)[] = [];

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "trpi-tls-manager-"));
	store = createTlsStore(dir);
});

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
	rmSync(dir, { recursive: true, force: true });
});

function fakeTimers() {
	let time = T0;
	let scheduled: (() => void) | null = null;
	const tasks: { task: () => void; delay: number; cancelled: boolean }[] = [];
	return {
		now: () => time,
		advanceTo(at: number) {
			time = at;
		},
		schedule(task: () => void, delay: number) {
			const entry = { task, delay, cancelled: false };
			tasks.push(entry);
			scheduled?.();
			return () => {
				entry.cancelled = true;
			};
		},
		delays: () => tasks.map((entry) => entry.delay),
		live: () => tasks.filter((entry) => !entry.cancelled),
		async runNext() {
			const entry = tasks.at(-1);
			if (!entry || entry.cancelled) throw new Error("nothing scheduled");
			const next = new Promise<void>((resolve) => {
				scheduled = resolve;
			});
			entry.task();
			await next;
		},
	};
}

type Timers = ReturnType<typeof fakeTimers>;

function fakeAcme(timers: Timers) {
	const orders: CertificateOrder[] = [];
	let failure: Error | null = null;
	const acme: AcmeClient = {
		async obtainCertificate(order) {
			orders.push(order);
			if (failure) throw failure;
			return issueTestCertificate({
				publicKey: parseCsr(order.csr).spki,
				identifiers: order.identifiers,
				notBefore: timers.now(),
				notAfter: timers.now() + VALIDITY,
			});
		},
	};
	return {
		acme,
		orders,
		failWith(error: Error | null) {
			failure = error;
		},
	};
}

function storeCertificate(
	identifiers: readonly CertificateIdentifier[],
	notBefore: number,
): string {
	const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const cert = issueTestCertificate({
		publicKey: pair.publicKey,
		identifiers,
		notBefore,
		notAfter: notBefore + VALIDITY,
	});
	store.writeCertificate("203.0.113.20", {
		cert,
		key: String(pair.privateKey.export({ type: "pkcs8", format: "pem" })),
	});
	return cert;
}

function manager(timers: Timers, acme: AcmeClient, extra: Partial<CertificateManagerOptions> = {}) {
	const created = createCertificateManager({
		identifiers: IP,
		directoryUrl: LETS_ENCRYPT_DIRECTORY,
		store,
		acme,
		now: timers.now,
		schedule: timers.schedule,
		random: () => 0.5,
		...extra,
	});
	cleanups.push(() => created.stop());
	return created;
}

test("obtains on first start over the real client and the http-01 handler, then reloads from the store", async () => {
	const timers = fakeTimers();
	let served: ReturnType<typeof createCertificateManager> | null = null;
	const port80 = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (request) => served?.http01Handler(request) ?? new Response("not ACME", { status: 418 }),
	});
	cleanups.push(() => port80.stop(true));
	const fake: FakeAcme = startFakeAcme({
		now: timers.now,
		profiles: ["classic", "shortlived"],
		fetchChallenge: async (token) => {
			const response = await fetch(
				`http://127.0.0.1:${port80.port}/.well-known/acme-challenge/${token}`,
			);
			return response.ok ? response.text() : null;
		},
	});
	cleanups.push(() => fake.stop());
	const acme = createAcmeClient({ accountKey: store.accountKey(), sleep: async () => {} });
	served = manager(timers, acme, { directoryUrl: fake.directoryUrl });
	const changes: ServedCertificate[] = [];
	served.onChange((certificate) => changes.push(certificate));

	const certificate = await served.start();

	expect(certificate).not.toBeNull();
	expect(new X509Certificate(certificate?.cert ?? "").checkIP("203.0.113.20")).toBe("203.0.113.20");
	expect(fake.orders).toEqual([{ identifiers: IP, profile: "shortlived" }]);
	expect(changes).toEqual([certificate as ServedCertificate]);
	expect(served.current()).toEqual(certificate);
	const stem = readdirSync(dir)
		.find((file) => file.endsWith(".pem"))
		?.slice(0, -".pem".length);
	expect(stem).toMatch(/^203\.0\.113\.20\.[0-9a-f]{8}$/);
	expect(statSync(join(dir, `${stem}.pem`)).mode & 0o777).toBe(0o600);
	expect(statSync(join(dir, "account.json")).mode & 0o777).toBe(0o600);
	expect(store.readCertificate(stem ?? "")?.cert).toBe(certificate?.cert ?? "");
	expect(served.http01Handler(new Request("http://203.0.113.20/index.html"))).toBeNull();
	expect(
		served.http01Handler(new Request("http://203.0.113.20/.well-known/acme-challenge/unknown"))
			?.status,
	).toBe(404);

	const offline = fakeAcme(timers);
	const restarted = manager(timers, offline.acme, { directoryUrl: fake.directoryUrl });
	expect((await restarted.start())?.cert).toBe(certificate?.cert ?? "");
	expect(offline.orders).toHaveLength(0);
});

test("renews once less than a third of the validity remains, checking hourly", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	const certificates = manager(timers, ca.acme);
	const changes: ServedCertificate[] = [];
	certificates.onChange((certificate) => changes.push(certificate));

	await certificates.start();
	expect(ca.orders).toHaveLength(1);
	expect(timers.delays()).toEqual([HOUR]);

	timers.advanceTo(T0 + 106 * HOUR);
	await timers.runNext();
	expect(ca.orders).toHaveLength(1);

	timers.advanceTo(T0 + 107 * HOUR);
	await timers.runNext();
	expect(ca.orders).toHaveLength(2);
	expect(changes.map((certificate) => certificate.notAfter)).toEqual([
		T0 + VALIDITY,
		T0 + 107 * HOUR + VALIDITY,
	]);
	expect(timers.delays()).toEqual([HOUR, HOUR, HOUR]);
	expect(ca.orders[1]?.profile).toBe("shortlived");
});

test("jitters the hourly check by up to a tenth either way", async () => {
	for (const [random, delay] of [
		[0, 3_240_000],
		[1, 3_960_000],
	] as const) {
		const timers = fakeTimers();
		await manager(timers, fakeAcme(timers).acme, { random: () => random }).start();
		expect(timers.delays()).toEqual([delay]);
	}
});

test("backs off from one minute, doubling to six hours, and keeps serving the still-valid certificate", async () => {
	const timers = fakeTimers();
	const stored = storeCertificate(IP, T0 - 120 * HOUR);
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("challenge", "port 80 is unreachable"));
	const certificates = manager(timers, ca.acme);
	const logged: unknown[] = [];
	observeLoggedErrors((scope, error) => logged.push({ scope, code: (error as AcmeError).code }));
	cleanups.push(() => observeLoggedErrors(null));

	expect((await certificates.start())?.cert).toBe(stored);
	for (let attempt = 0; attempt < 10; attempt++) await timers.runNext();
	expect(logged).toHaveLength(11);
	expect(logged[0]).toEqual({ scope: "tls", code: "TLS_ACME_FAILED" });

	expect(timers.delays().map((delay) => delay / MINUTE)).toEqual([
		1, 2, 4, 8, 16, 32, 64, 128, 256, 360, 360,
	]);
	expect(certificates.current()?.cert).toBe(stored);
	expect(store.readCertificate("203.0.113.20")?.cert).toBe(stored);

	ca.failWith(null);
	await timers.runNext();
	expect(certificates.current()?.cert).not.toBe(stored);
	expect(timers.delays().at(-1)).toBe(HOUR);
});

test("a first start with nothing to serve rejects, then retries no sooner than the CA's Retry-After", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("rate-limited", "too many certificates", 2 * HOUR));
	const certificates = manager(timers, ca.acme);
	const changes: ServedCertificate[] = [];
	certificates.onChange((certificate) => changes.push(certificate));

	await expect(certificates.start()).rejects.toMatchObject({
		code: "TLS_ACME_FAILED",
		reason: "rate-limited",
	});
	expect(certificates.current()).toBeNull();
	expect(timers.delays()).toEqual([2 * HOUR]);

	ca.failWith(null);
	await timers.runNext();
	expect(changes).toHaveLength(1);
	expect(timers.delays()).toEqual([2 * HOUR, HOUR]);
});

test("waiting for a first certificate keeps to the backoff, one order per try, and resolves with it", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("rate-limited", "too many certificates", 2 * HOUR));
	const certificates = manager(timers, ca.acme, { waitForFirst: true });
	let settled = false;
	const started = certificates.start().finally(() => {
		settled = true;
	});
	while (timers.delays().length === 0) await Bun.sleep(1);
	ca.failWith(new AcmeError("challenge", "port 80 is unreachable"));
	await timers.runNext();
	expect(settled).toBe(false);
	ca.failWith(null);
	await timers.runNext();
	expect((await started)?.notAfter).toBe(T0 + VALIDITY);
	expect(timers.delays()).toEqual([2 * HOUR, 2 * MINUTE, HOUR]);
	expect(ca.orders).toHaveLength(3);
});

test("stop ends the wait for a first certificate", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("challenge", "port 80 is unreachable"));
	const certificates = manager(timers, ca.acme, { waitForFirst: true });
	const started = certificates.start();
	while (timers.delays().length === 0) await Bun.sleep(1);
	certificates.stop();
	expect(await started).toBeNull();
	expect(timers.live()).toHaveLength(0);
});

test.each(["directory", "new-nonce", "new-order"] as const)(
	"a day-long Retry-After at %s is waited out in full",
	async (limited) => {
		const timers = fakeTimers();
		const fake = startFakeAcme({
			now: timers.now,
			fetchChallenge: async () => null,
			limitUnsigned: (path) => (path === limited ? "86400" : null),
			fail: (endpoint) =>
				endpoint === limited ? { status: 429, type: "rateLimited", retryAfter: "86400" } : null,
		});
		cleanups.push(() => fake.stop());
		const acme = createAcmeClient({ accountKey: store.accountKey(), sleep: async () => {} });
		const certificates = manager(timers, acme, { directoryUrl: fake.directoryUrl });
		await expect(certificates.start()).rejects.toMatchObject({ reason: "rate-limited" });
		expect(timers.delays()).toEqual([24 * HOUR]);
	},
);

test("a Retry-After longer than a timer can hold does not fire at once", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("rate-limited", "come back next year", 365 * 24 * HOUR));
	await expect(manager(timers, ca.acme).start()).rejects.toMatchObject({ reason: "rate-limited" });
	expect(timers.delays()).toEqual([2 ** 31 - 1]);
});

test("a Retry-After longer than a timer can hold is waited out over several timers before the next order", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	const wait = 60 * 24 * HOUR;
	ca.failWith(new AcmeError("rate-limited", "come back in two months", wait));
	const started = manager(timers, ca.acme, { waitForFirst: true }).start();
	while (timers.delays().length === 0) await Bun.sleep(1);
	ca.failWith(null);
	await timers.runNext();
	await timers.runNext();
	expect(ca.orders).toHaveLength(1);
	expect(timers.delays().reduce((sum, delay) => sum + delay)).toBe(wait);
	await timers.runNext();
	expect(ca.orders).toHaveLength(2);
	expect((await started)?.notAfter).toBe(T0 + VALIDITY);
});

test("a Retry-After past the last date there is only waits", async () => {
	const timers = fakeTimers();
	const ca = fakeAcme(timers);
	ca.failWith(new AcmeError("rate-limited", "never", 1e300));
	const certificates = manager(timers, ca.acme, { waitForFirst: true });
	const started = certificates.start();
	while (timers.delays().length === 0) await Bun.sleep(1);
	certificates.stop();
	expect(await started).toBeNull();
	expect(ca.orders).toHaveLength(1);
});

test("a stored certificate for other identifiers or another key is replaced on start", async () => {
	const timers = fakeTimers();
	storeCertificate([{ type: "ip", value: "203.0.113.21" }], T0);
	const ca = fakeAcme(timers);
	await manager(timers, ca.acme).start();
	expect(ca.orders).toHaveLength(1);

	const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const current = store.readCertificate("203.0.113.20");
	store.writeCertificate("203.0.113.20", {
		cert: current?.cert ?? "",
		key: String(other.privateKey.export({ type: "pkcs8", format: "pem" })),
	});
	await manager(timers, ca.acme).start();
	expect(ca.orders).toHaveLength(2);
});

test("certificates are stored per directory, Let's Encrypt production under the bare name", async () => {
	const timers = fakeTimers();
	storeCertificate(IP, T0);
	const ca = fakeAcme(timers);
	await manager(timers, ca.acme).start();
	expect(ca.orders).toHaveLength(0);
	await manager(timers, ca.acme, { directoryUrl: LETS_ENCRYPT_STAGING_DIRECTORY }).start();
	expect(ca.orders).toHaveLength(1);
	await manager(timers, ca.acme, { identifiers: [{ type: "ip", value: "2a01:4f8::1" }] }).start();
	expect(readdirSync(dir)).toContain("2a01_4f8__1.pem");
});

test("stop cancels the next check", async () => {
	const timers = fakeTimers();
	const certificates = manager(timers, fakeAcme(timers).acme);
	await certificates.start();
	certificates.stop();
	expect(timers.live()).toHaveLength(0);
});
