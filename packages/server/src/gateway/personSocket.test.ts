import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import {
	chmodSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessWhoami,
	claimTranscript,
	GATEWAY_HANDOFF_ROUTE,
	GATEWAY_HOST_SIGN_IN_PATH,
	GATEWAY_MODELS_ROUTE,
	type GatewayHandoff,
	sessionTranscript,
} from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import type { Server } from "bun";
import { tokenIdOf, tokenMac } from "../people";
import {
	CONTAINER_HOME,
	type CommandRunner,
	createContainerSpawner,
	createOsUserSpawner,
	type HostSpawner,
	nodeSpawnerFs,
	type SpawnerFs,
} from "../spawner";
import { createGateway } from "./gateway";

const PERSON_UID = 1001;
const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

/** A listener that says which one it is over HTTP and over a WebSocket; its models route answers `onModels`. */
function listenAs(
	name: string,
	path: string,
	received: string[] = [],
	onModels = () => new Response(null, { status: 204 }),
): Server<undefined> {
	const server = Bun.serve({
		unix: path,
		fetch(req, srv) {
			const { pathname } = new URL(req.url);
			if (pathname === GATEWAY_MODELS_ROUTE) return onModels();
			received.push(`${req.method} ${pathname}`);
			return srv.upgrade(req) ? undefined : new Response(name);
		},
		websocket: {
			open(ws) {
				ws.send(name);
			},
			message() {},
		},
	});
	chmodSync(path, 0o600);
	cleanup.push(() => server.stop(true));
	return server;
}

/** One person's machine under a temp root: the real spawner, with the privileged commands played in-process. */
function machine(onModels?: () => Response) {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trps-")));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const inRoot = (path: string) => (path.startsWith("/run/") ? join(root, path) : path);
	const rootOnly: string[] = [];
	listenAs("root-only", join(root, "docker.sock"), rootOnly);
	let bound = "";
	let host: Server<undefined> | null = null;
	let starts = 0;
	const start = () => {
		rmSync(bound, { force: true });
		host = listenAs(`host ${++starts}`, bound, [], onModels);
	};
	const die = () => {
		host?.stop(true);
		host = null;
	};
	const crash = () => {
		linkSync(bound, `${bound}.dead`);
		die();
		renameSync(`${bound}.dead`, bound);
	};
	const swapForLink = () => {
		symlinkSync(join(root, "docker.sock"), `${bound}.swap`);
		renameSync(`${bound}.swap`, bound);
	};
	const fs: SpawnerFs = {
		async stat(path) {
			const stat = await nodeSpawnerFs.stat(inRoot(path));
			return stat && { ...stat, uid: PERSON_UID };
		},
		remove: (path) => nodeSpawnerFs.remove(inRoot(path)),
		link: (path, name) => nodeSpawnerFs.link(inRoot(path), inRoot(name)),
		rename: (from, to) => nodeSpawnerFs.rename(inRoot(from), inRoot(to)),
	};
	return {
		root,
		inRoot,
		rootOnly,
		fs,
		start,
		die,
		crash,
		swapForLink,
		bindAt: (at: string) => (bound = at),
	};
}

type Machine = ReturnType<typeof machine>;

function clock() {
	let now = 0;
	return {
		now: () => now,
		sleep: async (ms: number) => {
			now += ms;
		},
	};
}

function osUsers(on: Machine): HostSpawner {
	const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
	let active = false;
	const run: CommandRunner = async (argv) => {
		const [command, ...args] = argv;
		if (command === "getent")
			return ok(`${args[1]}:x:${PERSON_UID}:${PERSON_UID}::/home/${args[1]}:/usr/sbin/nologin\n`);
		if (command === "install" && args[0] === "-d") {
			mkdirSync(on.inRoot(args.at(-1) ?? ""), { recursive: true });
		}
		if (command === "systemctl" && args[0] === "stop") {
			on.die();
			active = false;
		}
		if (command === "systemd-run" && args[0] !== "--version") {
			on.bindAt(on.inRoot(argv[argv.indexOf("--socket") + 1] ?? ""));
			on.start();
			active = true;
		}
		return ok(command === "systemctl" ? `ActiveState=${active ? "active" : "inactive"}\n` : "");
	};
	return createOsUserSpawner({
		run,
		thinkrailBinary: "/opt/thinkrail/bin/thinkrail",
		platform: "linux",
		fs: {
			...on.fs,
			stat: async (path) =>
				path === "/run/systemd/system"
					? { uid: 0, mode: 0o755, isSocket: false }
					: on.fs.stat(path),
		},
		...clock(),
	});
}

function containers(on: Machine): HostSpawner {
	const socketRoot = join(on.root, "containers");
	const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });
	let state = "";
	const run: CommandRunner = async (argv) => {
		const [command, verb] = argv;
		if (command === "install" && verb === "-d") mkdirSync(argv.at(-1) ?? "", { recursive: true });
		if (command !== "docker") return ok();
		if (verb === "container") {
			return state ? ok(state) : { exitCode: 1, stdout: "", stderr: "No such container" };
		}
		if (verb === "rm") {
			on.die();
			state = "";
		}
		if (verb === "run") {
			const mount = argv.find((arg) => arg.endsWith(":/run/thinkrail")) ?? "";
			const name = basename(argv[argv.indexOf("--socket") + 1] ?? "");
			on.bindAt(join(mount.split(":")[0] ?? "", name));
			on.start();
			state = "running";
		}
		return ok();
	};
	return createContainerSpawner({
		engine: "docker",
		image: "thinkrail-host:1.2.3",
		run,
		socketRoot,
		hostUid: PERSON_UID,
		platform: "linux",
		fs: on.fs,
		...clock(),
	});
}

/** A gateway over that machine, and its one person's signed-in browser. */
async function openHost(on: Machine, spawner: HostSpawner) {
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	const gateway = await createGateway({
		port: 0,
		hostname: "127.0.0.1",
		spawner: {
			...spawner,
			ensure: async (spec) => ({ socketPath: on.inRoot((await spawner.ensure(spec)).socketPath) }),
		},
		dir: join(on.root, "gateway"),
		...(spawner.kind === "container"
			? {
					personSocket: (user: string) => join(on.root, "containers", user, "host.sock"),
					personDataDir: () => `${CONTAINER_HOME}/.thinkrail`,
				}
			: {}),
		llmPort: 0,
		hostPorts: { first, last: first + 3 },
	});
	cleanup.push(() => gateway.stop());
	const origin = `http://127.0.0.1:${gateway.port}`;
	const post = (path: string, body: unknown, cookie = "") =>
		fetch(`${origin}${path}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
				Cookie: cookie,
			},
			body: JSON.stringify(body),
		});
	const get = async <T>(path: string) => (await (await fetch(`${origin}${path}`)).json()) as T;
	const cookieOf = (answer: Response) =>
		(answer.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	const who = await get<AccessWhoami>("/gateway/access/whoami");
	const nextChallenge = async () =>
		(await get<{ challenge: string }>("/gateway/access/challenge")).challenge;
	const challenge = await nextChallenge();
	const pair = generateKeyPairSync("ed25519");
	const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
	const token = gateway.claimToken?.token ?? "";
	const tokenId = tokenIdOf(token);
	const signed = (transcript: Uint8Array) =>
		sign(null, transcript, pair.privateKey).toString("base64url");
	await post("/gateway/access/claim", {
		tokenId,
		challenge,
		devicePublicKey,
		deviceName: "Laptop",
		personName: "Ada",
		signature: signed(claimTranscript(who.hostPublicKey, challenge, tokenId)),
		mac: tokenMac(token, devicePublicKey, challenge),
	});
	const sessionChallenge = await nextChallenge();
	const session = await post("/gateway/access/session", {
		devicePublicKey,
		challenge: sessionChallenge,
		signature: signed(sessionTranscript(who.hostPublicKey, sessionChallenge)),
	});
	const handedOff = await post(GATEWAY_HANDOFF_ROUTE, {}, cookieOf(session));
	const handoff = (await handedOff.json()) as GatewayHandoff;
	const signedIn = await fetch(`${handoff.origin}${GATEWAY_HOST_SIGN_IN_PATH}`, {
		method: "POST",
		redirect: "manual",
		headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: origin },
		body: new URLSearchParams({ token: handoff.token }).toString(),
	});
	const headers = { Cookie: cookieOf(signedIn) };
	return {
		send: async () => {
			const url = `${handoff.origin}/containers/create`;
			return (await fetch(url, { method: "POST", headers, body: "{}" })).text();
		},
		load: async () => (await fetch(`${handoff.origin}/version`, { headers })).status,
		connect: () => {
			const ws = new ClientWebSocket(`${handoff.origin.replace("http", "ws")}/ws`, { headers });
			const closed = new Promise<string>((resolve) => {
				ws.onclose = () => resolve("closed");
			});
			const greeted = new Promise<string>((resolve) => {
				ws.onmessage = (event) => resolve(String(event.data));
			});
			return { closed, answer: Promise.race([greeted, closed]) };
		},
	};
}

/** Bun's client, which takes headers; the DOM lib in scope types only the browser's. */
const ClientWebSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

describe.skipIf(process.platform !== "linux").each([
	["os-user", osUsers],
	["container", containers],
] as const)("the socket the gateway reaches a person's host on (%s)", (_kind, backend) => {
	test("stays their own host's after they swap the path for a link", async () => {
		const on = machine();
		const { send, connect } = await openHost(on, backend(on));
		expect(await send()).toBe("host 1");

		on.swapForLink();

		expect(await Promise.all([send(), send(), send()])).toEqual(["host 1", "host 1", "host 1"]);
		expect(await connect().answer).toBe("host 1");
		expect(on.rootOnly).toEqual([]);
	});

	test("is never the link's target once their host is gone, and a restart recovers", async () => {
		const on = machine();
		const { send, load, connect } = await openHost(on, backend(on));
		expect(await send()).toBe("host 1");

		on.die();
		on.swapForLink();

		expect(await connect().answer).toBe("closed");
		expect(await load()).toBe(503);
		expect(on.rootOnly).toEqual([]);
		expect(await send()).toBe("host 2");
		expect(await connect().answer).toBe("host 2");
		expect(on.rootOnly).toEqual([]);
	});

	test("follows a host that its supervisor restarted on a new socket", async () => {
		const on = machine();
		const { send, connect } = await openHost(on, backend(on));
		const open = connect();
		expect(await open.answer).toBe("host 1");

		on.die();
		on.start();
		await open.closed;

		expect(await send()).toBe("host 2");
	});

	test("is found again by a page that only reconnects its WebSocket while the host restarts", async () => {
		const on = machine();
		const { connect } = await openHost(on, backend(on));
		const open = connect();
		expect(await open.answer).toBe("host 1");

		on.crash();
		await open.closed;
		expect(await connect().answer).toBe("closed");
		on.start();

		expect(await connect().answer).toBe("host 2");
	});

	test("is where the models push ends, whatever redirect their host answers", async () => {
		const reached: string[] = [];
		const internal = Bun.serve({
			port: 0,
			hostname: "127.0.0.1",
			fetch(req) {
				reached.push(req.method);
				return new Response("internal");
			},
		});
		cleanup.push(() => internal.stop(true));
		const on = machine(() => Response.redirect(internal.url.href, 307));
		const { send } = await openHost(on, backend(on));

		expect(await send()).toBe("host 1");
		expect(reached).toEqual([]);
	});
});
