import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewaySpawnerSetting } from "@thinkrail/contracts";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { CONTAINER_HOME, type CommandRunner, osUserForPerson } from "../spawner";
import {
	CONTAINER_SOCKET_ROOT,
	gatewaySpawner,
	OS_USER_LAYOUT,
	readSpawnerSetting,
	writeSpawnerSetting,
} from "./spawnerSetting";

const root = mkdtempSync(join(tmpdir(), "thinkrail-spawner-setting-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const dirWith = (text: string | null): string => {
	const dir = mkdtempSync(join(root, "gateway-"));
	if (text !== null) writeFileSync(join(dir, "spawner.json"), text);
	return dir;
};

const codeOf = async (run: () => unknown): Promise<string | undefined> => {
	try {
		await run();
		return undefined;
	} catch (error) {
		return errorCodeOf(error);
	}
};

const unsupported: CommandRunner = async () => ({ exitCode: 1, stdout: "", stderr: "" });
const CONTAINER: GatewaySpawnerSetting = {
	kind: "container",
	engine: "podman",
	image: "ghcr.io/jetbrains/thinkrail-host:1.2.3",
};

describe("the gateway's Spawner setting", () => {
	test("is OS users until spawner.json names containers", () => {
		expect(readSpawnerSetting(dirWith(null))).toEqual({ kind: "os-user" });
		expect(readSpawnerSetting(dirWith(JSON.stringify({ kind: "os-user" })))).toEqual({
			kind: "os-user",
		});
		expect(
			readSpawnerSetting(dirWith(JSON.stringify({ ...CONTAINER, network: "thinkrail-hosts" }))),
		).toEqual({ ...CONTAINER, network: "thinkrail-hosts" });
	});

	test("is kept 0600 for the next start once chosen", () => {
		const dir = dirWith(null);
		writeSpawnerSetting(dir, { ...CONTAINER, network: "tr-hosts" });
		expect(readSpawnerSetting(dir)).toEqual({ ...CONTAINER, network: "tr-hosts" });
		expect(statSync(join(dir, "spawner.json")).mode & 0o777).toBe(0o600);
	});

	test("refuses a setting it cannot read, so the gateway does not start on a guess", async () => {
		for (const text of [
			"{",
			JSON.stringify({ kind: "vm" }),
			JSON.stringify({ kind: "container", engine: "lxc", image: "x" }),
			JSON.stringify({ kind: "container", engine: "docker" }),
		]) {
			expect(await codeOf(() => readSpawnerSetting(dirWith(text)))).toBe("SPAWNER_INVALID_SPEC");
		}
		const unreadable = dirWith(null);
		mkdirSync(join(unreadable, "spawner.json"));
		expect(await codeOf(() => readSpawnerSetting(unreadable))).toBe("SPAWNER_INVALID_SPEC");
		expect(
			await codeOf(() => gatewaySpawner({ ...CONTAINER, image: "--privileged" }, "/opt/tr")),
		).toBe("SPAWNER_INVALID_SPEC");
	});

	test("builds each backend through createSpawner with the paths its specs must have", async () => {
		const personId = "p_olya";
		const osUser = osUserForPerson(personId);
		const specFor = (built: ReturnType<typeof gatewaySpawner>) => ({
			personId,
			osUser,
			socketPath: built.personSocket(osUser),
			dataDir: built.personDataDir(osUser),
			gatewaySecretFile: join(root, "links", `${osUser}.json`),
			env: {},
		});

		const users = gatewaySpawner({ kind: "os-user" }, "/opt/thinkrail/bin/thinkrail", unsupported);
		expect(users.spawner.kind).toBe("os-user");
		expect(users.personSocket(osUser)).toBe(OS_USER_LAYOUT.personSocket(osUser));
		expect(await codeOf(() => users.spawner.ensure(specFor(users)))).toBe("SPAWNER_UNSUPPORTED");

		const containers = gatewaySpawner(CONTAINER, "/opt/thinkrail/bin/thinkrail", unsupported);
		expect(containers.spawner.kind).toBe("container");
		expect(containers.personSocket(osUser)).toBe(`${CONTAINER_SOCKET_ROOT}/${osUser}/host.sock`);
		expect(containers.personDataDir(osUser)).toBe(`${CONTAINER_HOME}/.thinkrail`);
		expect(await codeOf(() => containers.spawner.ensure(specFor(containers)))).toBe(
			"SPAWNER_UNSUPPORTED",
		);
		expect(
			await codeOf(() =>
				containers.spawner.ensure({
					...specFor(containers),
					socketPath: users.personSocket(osUser),
				}),
			),
		).toBe("SPAWNER_INVALID_SPEC");
	});
});
