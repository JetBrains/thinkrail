import { afterAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimTranscript, sessionTranscript } from "@thinkrail/contracts";
import {
	claim,
	createPeopleState,
	issueChallenge,
	mintClaimToken,
	signIn,
	signOut,
	tokenIdOf,
	tokenMac,
} from "../people";
import { HANDOFF_TTL_MS, HostSessions } from "./handoff";

const root = mkdtempSync(join(tmpdir(), "trpi-handoff-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let clock = 1_000_000;
const now = () => clock;
const state = createPeopleState(join(root, "access"), { env: {}, now });
const pair = generateKeyPairSync("ed25519");
const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
const signed = (data: Uint8Array) => sign(null, data, pair.privateKey).toString("base64url");

function signedIn(): string {
	const { challenge } = issueChallenge(state);
	return signIn(state, {
		devicePublicKey,
		challenge,
		signature: signed(sessionTranscript(state.identity.publicKey, challenge)),
	}).session.value;
}

function claimed(): string {
	const token = mintClaimToken(state);
	if (!token) throw new Error("a fresh state mints a claim token");
	const { challenge } = issueChallenge(state);
	const tokenId = tokenIdOf(token.token);
	claim(state, {
		tokenId,
		challenge,
		devicePublicKey,
		deviceName: "Laptop",
		personName: "Ada",
		signature: signed(claimTranscript(state.identity.publicKey, challenge, tokenId)),
		mac: tokenMac(token.token, devicePublicKey, challenge),
	});
	return signedIn();
}

const session = claimed();
const personId = state.store.ownerPersonId() ?? "";
const sessions = new HostSessions(() => state, now);

test("a handoff token is redeemed once, at its own port, before it expires", () => {
	const { token, expiresAt } = sessions.mint(session, 8443);
	expect(expiresAt).toBe(clock + HANDOFF_TTL_MS);
	const alias = sessions.redeem(token, 8443);
	expect(alias).not.toBeNull();
	expect(sessions.aliasAt(alias, 8443)?.personId ?? null).toBe(personId);
	expect(sessions.aliasAt(alias, 8444)?.personId ?? null).toBeNull();
	expect(sessions.redeem(token, 8443)).toBeNull();

	const elsewhere = sessions.mint(session, 8443);
	expect(sessions.redeem(elsewhere.token, 8444)).toBeNull();
	expect(sessions.redeem(elsewhere.token, 8443)).toBeNull();

	const late = sessions.mint(session, 8443);
	clock += HANDOFF_TTL_MS;
	expect(sessions.redeem(late.token, 8443)).toBeNull();
	expect(sessions.redeem("never-minted", 8443)).toBeNull();
});

test("an alias lives as long as the gateway session it stands for, whatever another device does", () => {
	const alias = sessions.redeem(sessions.mint(session, 8443).token, 8443);
	const newer = sessions.redeem(sessions.mint(session, 8443).token, 8443);
	expect(newer).toBe(alias);
	expect(sessions.aliasAt(newer, 8443)?.personId ?? null).toBe(personId);

	const phone = state.store.addDevice(personId, { name: "Phone", publicKey: "phone-key" });
	const other = state.sessions.create(personId, phone.id).value;
	const otherAlias = sessions.redeem(sessions.mint(other, 8443).token, 8443);
	signOut(state, { session, ownerSession: null });
	expect(sessions.aliasAt(newer, 8443)?.personId ?? null).toBeNull();
	expect(sessions.aliasAt(otherAlias, 8443)?.personId ?? null).toBe(personId);
	expect(sessions.redeem(sessions.mint(session, 8443).token, 8443)).toBeNull();
});

test("another tab of the same browser keeps the invite the first one came with, and can bring one", () => {
	const again = signedIn();
	const first = sessions.redeem(sessions.mint(again, 8443, "invite-1").token, 8443);
	expect(sessions.redeem(sessions.mint(again, 8443).token, 8443)).toBe(first);
	expect(sessions.aliasAt(first, 8443)?.inviteId).toBe("invite-1");
	expect(sessions.redeem(sessions.mint(again, 8443, "invite-2").token, 8443)).toBe(first);
	expect(sessions.aliasAt(first, 8443)?.inviteId).toBe("invite-2");
});
