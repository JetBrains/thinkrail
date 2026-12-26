import { afterAll, beforeAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { resetConfigCache } from "../settings";
import { type CreateServerOptions, createServer, type RunningServer } from "./server";

interface IsolatedHostOptions {
	server?: CreateServerOptions;
	gitCeiling?: boolean;
}

export interface IsolatedHost {
	root: string;
	readonly server: RunningServer;
}

export function useIsolatedHost(name: string, options: IsolatedHostOptions = {}): IsolatedHost {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), `trpi-${name}-`)));
	const overrides: Record<string, string> = {
		THINKRAIL_DATA_DIR: join(root, "data"),
		PI_CODING_AGENT_DIR: join(root, "agent"),
		PI_OFFLINE: "1",
		...(options.gitCeiling ? { GIT_CEILING_DIRECTORIES: root } : {}),
	};
	const saved = Object.keys(overrides).map((key) => [key, process.env[key]] as const);
	let running: RunningServer | undefined;

	beforeAll(async () => {
		Object.assign(process.env, overrides);
		resetConfigCache();
		await resetJbcentralStateForTests();
		configurePiRuntime(null);
		running = await createServer({ port: 0, host: "127.0.0.1", ...options.server });
	});

	afterAll(async () => {
		await running?.shutdown();
		resetAnalyticsForTests();
		await resetJbcentralStateForTests();
		configurePiRuntime(null);
		resetConfigCache();
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(root, { recursive: true, force: true });
	});

	return {
		root,
		get server() {
			if (!running) throw new Error("the isolated host is not started yet");
			return running;
		},
	};
}
