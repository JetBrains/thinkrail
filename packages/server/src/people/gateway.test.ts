import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { ANONYMOUS } from "../access";
import { attributeGateway, createPeopleState, mintViewToken, viewPrincipal } from "./flows";
import {
	bindGatewayOwner,
	encodeGatewayLink,
	GATEWAY_MAX_SKEW_MS,
	type GatewayLink,
	GatewayVerifier,
	gatewayKey,
	newGatewaySecret,
	parseGatewayLink,
	readGatewayLink,
	signGatewayPrincipal,
} from "./gateway";

const dirs: string[] = [];
const tempDir = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "trpi-gateway-people-"));
	dirs.push(dir);
	return dir;
};

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HEAD = { method: "GET", path: "/access/whoami?x=1" };
const link: GatewayLink = { personId: "p_olya", name: "Olya", secret: newGatewaySecret() };

describe("gateway-signed principals", () => {
	test("a fresh signature names the person once; a replay, another key, method or target is refused", () => {
		let now = 1_000_000;
		const verifier = new GatewayVerifier(link.secret, () => now);
		const header = signGatewayPrincipal(link.secret, HEAD, "p_olya", now);

		expect(verifier.verify(header, HEAD)).toBe("p_olya");
		expect(verifier.verify(header, HEAD)).toBeNull();

		const other = newGatewaySecret();
		expect(verifier.verify(signGatewayPrincipal(other, HEAD, "p_olya", now), HEAD)).toBeNull();
		const signed = signGatewayPrincipal(link.secret, HEAD, "p_olya", now);
		expect(verifier.verify(signed, { ...HEAD, method: "POST" })).toBeNull();
		expect(verifier.verify(signed, { ...HEAD, path: "/access/whoami" })).toBeNull();
		now += 1;
		expect(verifier.verify(signGatewayPrincipal(link.secret, HEAD, "p_dana", now), HEAD)).toBe(
			"p_dana",
		);
	});

	test("a forged person id breaks the MAC, and anything malformed is refused", () => {
		const now = 5_000_000;
		const verifier = new GatewayVerifier(link.secret, () => now);
		const [version, , at, nonce, mac] = signGatewayPrincipal(
			link.secret,
			HEAD,
			"p_olya",
			now,
		).split(".");
		const forged = [version, Buffer.from("p_admin").toString("base64url"), at, nonce, mac].join(
			".",
		);
		expect(verifier.verify(forged, HEAD)).toBeNull();
		for (const header of ["", "v1", "v2.a.1.b.c", `v1.${"!".repeat(4)}.1.b.c`, "v1.a.x.b.c"]) {
			expect(verifier.verify(header, HEAD)).toBeNull();
		}
	});

	test(`a signature more than ${GATEWAY_MAX_SKEW_MS / 1000} s off the host's clock is refused`, () => {
		const now = 10_000_000;
		const verifier = new GatewayVerifier(link.secret, () => now);
		const stale = signGatewayPrincipal(link.secret, HEAD, "p_olya", now - GATEWAY_MAX_SKEW_MS - 1);
		const ahead = signGatewayPrincipal(link.secret, HEAD, "p_olya", now + GATEWAY_MAX_SKEW_MS + 1);
		const edge = signGatewayPrincipal(link.secret, HEAD, "p_olya", now - GATEWAY_MAX_SKEW_MS);
		expect(verifier.verify(stale, HEAD)).toBeNull();
		expect(verifier.verify(ahead, HEAD)).toBeNull();
		expect(verifier.verify(edge, HEAD)).toBe("p_olya");
	});
});

describe("gateway links", () => {
	test("round-trips through its file and refuses a malformed one with a code", () => {
		const dir = tempDir();
		const path = join(dir, "gateway-secret");
		writeFileSync(path, encodeGatewayLink(link));
		expect(readGatewayLink(path)).toEqual(link);
		expect(parseGatewayLink(JSON.stringify({ version: 1, personId: "p", secret: "short" }))).toBe(
			null,
		);
		writeFileSync(path, "{}");
		let code: string | undefined;
		try {
			readGatewayLink(path);
		} catch (error) {
			code = errorCodeOf(error);
		}
		expect(code).toBe("GATEWAY_LINK_INVALID");
	});
});

describe("attribution on a gateway-spawned host", () => {
	test("a guest whose last share has ended is nobody, and the same person again with a new one", () => {
		let now = 1_000;
		const state = createPeopleState(tempDir(), { env: {}, now: () => now });
		bindGatewayOwner(state, link);
		const chat = (id: string) => ({ kind: "session", id }) as const;
		const dana = state.store.addPerson({
			name: "Dana",
			on: chat("s1"),
			role: "viewer",
			expiresAt: 2_000,
			identities: [gatewayKey("p_dana")],
		});
		expect(attributeGateway(state, link, "p_dana")).toMatchObject({ personId: dana.id });
		now = 2_001;
		expect(attributeGateway(state, link, "p_dana")).toBe(ANONYMOUS);
		state.store.addGrant(dana.id, { on: chat("s2"), role: "viewer" });
		expect(attributeGateway(state, link, "p_dana")).toMatchObject({ personId: dana.id });
	});

	test("the person it runs for is the owner; another holds their own identity, or is nobody", () => {
		const state = createPeopleState(tempDir(), { env: {} });
		bindGatewayOwner(state, link);
		expect(state.store.ownerPerson().name).toBe("Olya");
		bindGatewayOwner(state, { ...link, name: "Renamed" });
		expect(state.store.ownerPerson().name).toBe("Olya");

		expect(attributeGateway(state, link, "p_olya")).toMatchObject({ kind: "owner" });
		expect(attributeGateway(state, link, "p_dana")).toBe(ANONYMOUS);
		const dana = state.store.addPerson({
			name: "Dana",
			role: "prompter",
			identities: [gatewayKey("p_dana")],
		});
		const principal = attributeGateway(state, link, "p_dana");
		expect(principal).toMatchObject({
			kind: "person",
			personId: dana.id,
			deviceId: gatewayKey("p_dana"),
		});

		const view = mintViewToken(state, principal, "w1", "pages/index.html");
		expect(viewPrincipal(state, view.token, "w1", "pages/index.html")).toMatchObject({
			personId: dana.id,
		});
	});
});
