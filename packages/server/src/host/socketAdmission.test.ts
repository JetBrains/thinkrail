import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	accessCookieNames,
	PROTOCOL_VERSION,
	type ServerWelcome,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import type { Role } from "../access";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV, peopleState, revokeDevice, rotateOwnerToken, setRole } from "../people";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, serverFrames, until } from "./testFixtures";

const HELD_FOLDER = "held-folder";

interface Gate {
	entered: boolean;
	release(): void;
	readonly opened: Promise<void>;
}

let gate: Gate | null = null;
const realStat = fsPromises.stat;
mock.module("node:fs/promises", () => ({
	...fsPromises,
	stat: (...args: Parameters<typeof realStat>) => {
		const held = gate;
		if (!held || !String(args[0]).endsWith(HELD_FOLDER)) return realStat(...args);
		held.entered = true;
		return held.opened.then(() => realStat(...args));
	},
}));

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-socket-admission-")));
let server: RunningServer;

beforeAll(async () => {
	const data = join(root, "data");
	mkdirSync(data, { recursive: true });
	writeFileSync(
		join(data, "projects.json"),
		JSON.stringify([
			{
				id: "held",
				name: "held",
				path: join(root, HELD_FOLDER),
				slug: "held",
				lastOpened: 1,
				closed: true,
			},
		]),
	);
	process.env.THINKRAIL_DATA_DIR = data;
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
});

afterEach(() => {
	gate?.release();
	gate = null;
});

afterAll(async () => {
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	resetConfigCache();
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
		[OWNER_TOKEN_ENV, saved.owner],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

/** Holds the upgrade's recent-folder refresh until released: the `await` the principal must outlive. */
function holdRefresh(): Gate {
	let release = () => {};
	const opened = new Promise<void>((resolve) => {
		release = resolve;
	});
	const held: Gate = { entered: false, release, opened };
	gate = held;
	return held;
}

function personCookie(role: Role, name: string) {
	const state = peopleState();
	const person = state.store.addPerson({ name, role });
	const device = state.store.addDevice(person.id, {
		name: "Phone",
		publicKey: Buffer.alloc(32, name.charCodeAt(0)).toString("base64url"),
	});
	const session = state.sessions.create(person.id, device.id);
	const cookie = `${accessCookieNames(server.port).session}=${session.value}`;
	return { person, device, headers: { Cookie: cookie } };
}

/** Opens `/ws` with `headers`, runs `meanwhile` while the refresh is held, then lets the upgrade go on. */
async function upgradeAcross(
	client: string,
	headers: Record<string, string>,
	meanwhile: () => void,
): Promise<{ status: string; welcome: () => ServerWelcome | undefined }> {
	const held = holdRefresh();
	const raw = rawSocketClient(
		server.port,
		`/ws?client=${client}&protocol=${PROTOCOL_VERSION}`,
		headers,
	);
	try {
		await until(() => held.entered, "the upgrade to wait on the folder refresh");
		meanwhile();
		held.release();
		await until(() => raw.received().includes("\r\n\r\n"), "the upgrade's answer");
		const status = raw.received().toString().split("\r\n", 1)[0] ?? "";
		const welcome = () => {
			const frame = serverFrames(raw.received()).find((candidate) =>
				candidate.text.includes(WS_CHANNELS.serverWelcome),
			);
			return frame ? (JSON.parse(frame.text) as { data: ServerWelcome }).data : undefined;
		};
		if (status.includes(" 101 ")) await until(() => welcome() !== undefined, "the welcome");
		return { status, welcome };
	} finally {
		raw.socket.destroy();
	}
}

test("a device revoked while its upgrade waits is refused, not admitted on the old session", async () => {
	const olya = personCookie("full", "Olya");
	const { status, welcome } = await upgradeAcross("revoked-meanwhile", olya.headers, () => {
		revokeDevice(peopleState(), olya.device.id);
	});
	expect(status).toBe("HTTP/1.1 401 Unauthorized");
	expect(welcome()).toBeUndefined();
});

test("a person downgraded while their upgrade waits is admitted with the new role", async () => {
	const ivan = personCookie("full", "Ivan");
	const { status, welcome } = await upgradeAcross("downgraded-meanwhile", ivan.headers, () => {
		setRole(peopleState(), ivan.person.id, "viewer");
	});
	expect(status).toBe("HTTP/1.1 101 Switching Protocols");
	expect(welcome()?.access?.principal).toMatchObject({ kind: "person", role: "viewer" });
});

test("an owner session ended by a rotation while its upgrade waits is refused", async () => {
	const login = await fetch(`http://127.0.0.1:${server.port}/?owner=${server.ownerToken}`, {
		redirect: "manual",
	});
	const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	const { status } = await upgradeAcross("rotated-meanwhile", { Cookie: cookie }, () => {
		rotateOwnerToken(peopleState());
	});
	expect(status).toBe("HTTP/1.1 401 Unauthorized");
});
