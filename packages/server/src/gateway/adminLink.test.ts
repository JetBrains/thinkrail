import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessWhoami,
	claimTranscript,
	type GatewayState,
	joinTranscript,
	sessionTranscript,
} from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { tokenIdOf, tokenMac } from "../people";
import { type GatewayAdminLink, requestGatewayAdminLink } from "./adminLink";
import { createGateway, type RunningGateway } from "./gateway";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-admin-")));
const dir = join(root, "gateway");
const onUnix = test.skipIf(process.platform === "win32");
let gateway: RunningGateway;
let origin: string;
let who: AccessWhoami;

interface Browser {
	readonly publicKey: string;
	readonly privateKey: KeyObject;
}

function browser(): Browser {
	const pair = generateKeyPairSync("ed25519");
	return {
		publicKey: String(pair.publicKey.export({ format: "jwk" }).x),
		privateKey: pair.privateKey,
	};
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
	fetch(`${origin}${path}`, {
		method: "POST",
		headers: { [ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value, ...headers },
		body: JSON.stringify(body),
	});

const challenge = async (): Promise<string> =>
	((await (await fetch(`${origin}/gateway/access/challenge`)).json()) as { challenge: string })
		.challenge;

/** Opens a printed link as the page does; answers the status of the claim or join. */
async function open(link: GatewayAdminLink, { publicKey, privateKey }: Browser): Promise<number> {
	const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get("k") ?? "";
	const id = tokenIdOf(token);
	const fresh = await challenge();
	const transcript = link.kind === "claim" ? claimTranscript : joinTranscript;
	const answer = await post(`/gateway/access/${link.kind}`, {
		tokenId: id,
		inviteId: id,
		challenge: fresh,
		devicePublicKey: publicKey,
		deviceName: "Laptop",
		personName: "Ada",
		signature: sign(null, transcript(who.hostPublicKey, fresh, id), privateKey).toString(
			"base64url",
		),
		mac: tokenMac(token, publicKey, fresh),
	});
	return answer.status;
}

async function adminState({ publicKey, privateKey }: Browser): Promise<GatewayState> {
	const fresh = await challenge();
	const signature = sign(null, sessionTranscript(who.hostPublicKey, fresh), privateKey);
	const signedIn = await post("/gateway/access/session", {
		devicePublicKey: publicKey,
		challenge: fresh,
		signature: signature.toString("base64url"),
	});
	const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	const answer = await fetch(`${origin}/gateway/api/state`, { headers: { Cookie: cookie } });
	expect(answer.status).toBe(200);
	return (await answer.json()) as GatewayState;
}

const linkOf = async (): Promise<GatewayAdminLink> => {
	const link = await requestGatewayAdminLink(dir);
	if (!link) throw new Error("the running gateway gave no link");
	return link;
};

beforeAll(async () => {
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	gateway = await createGateway({
		port: 0,
		hostname: "127.0.0.1",
		spawner: {
			kind: "os-user",
			ensure: async () => ({ socketPath: "" }),
			stop: async () => {},
			status: async () => "stopped",
		},
		dir,
		llmPort: 0,
		hostPorts: { first, last: first },
	});
	origin = `http://127.0.0.1:${gateway.port}`;
	who = (await (await fetch(`${origin}/gateway/access/whoami`)).json()) as AccessWhoami;
});

afterAll(() => {
	gateway.stop();
	rmSync(root, { recursive: true, force: true });
});

onUnix(
	"whoever can open the gateway's folder gets back in: a claim, then one more device for the admin, each once",
	async () => {
		const claim = await linkOf();
		expect(claim.kind).toBe("claim");
		expect(claim.url).toStartWith(`${origin}/gateway/claim#k=`);
		const lost = browser();
		expect(await open(claim, lost)).toBe(200);

		const join = await linkOf();
		expect(join.kind).toBe("join");
		expect(join.url).toStartWith(`${origin}/gateway/join#k=`);
		expect(join.url).toEndWith("&device=1");
		expect(join.expiresAt - Date.now()).toBeLessThanOrEqual(10 * 60_000);
		const fresh = browser();
		expect(await open(join, fresh)).toBe(200);
		expect(await open(join, browser())).toBe(404);
		const { people } = (await adminState(fresh)).access;
		expect(people.map(({ name, owner, devices }) => [name, owner, devices.length])).toEqual([
			["Ada", true, 2],
		]);
	},
);

onUnix(
	"the link comes only over the folder's own socket, and only for the gateway's secret",
	async () => {
		const secret = readFileSync(join(dir, "access", "owner-token"), "utf8").trim();
		const bearer = { Authorization: `Bearer ${secret}` };
		for (const path of ["/admin-link", "/gateway/admin-link", "/access/owner-link"]) {
			expect((await post(path, {}, bearer)).status).toBe(404);
		}
		for (const path of ["/gateway/access/owner-link", "/gateway/access/claim-link"]) {
			expect((await post(path, {}, bearer)).status).toBe(403);
		}
		expect((await post("/gateway/api/invite", { admin: true }, bearer)).status).toBe(403);

		const socket = join(dir, "local", "gateway.sock");
		expect(statSync(join(dir, "local")).mode & 0o777).toBe(0o700);
		expect(statSync(socket).mode & 0o777).toBe(0o600);
		const local = (path: string, headers: Record<string, string>) =>
			fetch(`http://localhost${path}`, { unix: socket, method: "POST", headers });
		expect((await local("/admin-link", {})).status).toBe(403);
		expect((await local("/admin-link", { Authorization: "Bearer wrong" })).status).toBe(403);
		expect((await local("/gateway/api/invite", bearer)).status).toBe(404);
	},
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
	"no link for a user the folder is closed to, or without a running gateway",
	async () => {
		chmodSync(dir, 0o000);
		try {
			expect(await requestGatewayAdminLink(dir)).toBeNull();
		} finally {
			chmodSync(dir, 0o700);
		}
		expect(await requestGatewayAdminLink(join(root, "none"))).toBeNull();
	},
);
