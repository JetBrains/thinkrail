import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const desktopDir = resolve(import.meta.dir, "..");

function normalizePath(path: string): string {
	const real = realpathSync(path);
	return process.platform === "win32" ? real.toLowerCase() : real;
}

function normalizeCwds(cwds: Record<string, string>): Record<string, string> {
	return Object.fromEntries(Object.entries(cwds).map(([key, path]) => [key, normalizePath(path)]));
}

const outcomes = {
	boot: "host boot failure quits directly",
	listener: "listener failure after host acquisition shuts the host down before quitting",
} as const;

const cases = [
	{ failure: "boot", userData: "getter", home: "present", pendingInstall: false, updater: "ok" },
	{
		failure: "boot",
		userData: "override",
		home: "present",
		pendingInstall: false,
		updater: "broken",
	},
	{
		failure: "boot",
		userData: "override",
		home: "present",
		pendingInstall: true,
		updater: "broken",
	},
	{
		failure: "listener",
		userData: "override",
		home: "present",
		pendingInstall: true,
		updater: "ok",
	},
	{
		failure: "listener",
		userData: "getter",
		home: "present",
		pendingInstall: false,
		updater: "ok",
	},
	{
		failure: "listener",
		userData: "override",
		home: "missing",
		pendingInstall: false,
		updater: "ok",
	},
] as const;

for (const { failure, userData, home, pendingInstall, updater } of cases) {
	const location =
		home === "missing"
			? "stays in the launch directory when home is missing"
			: "reads bundle metadata before leaving for home";
	const splash = pendingInstall ? "behind an update splash" : "behind a startup splash";
	const updates = updater === "broken" ? ", with an updater that cannot be configured" : "";
	test(`${outcomes[failure]} even if the error dialog fails; ${location} ${splash} (user data from ${userData})${updates}`, () => {
		const root = mkdtempSync(join(tmpdir(), "thinkrail-desktop-startup-"));
		try {
			const runtimePath = join(root, "app", "runtime", "server-runtime.ts");
			const userDataPath = join(root, "user-data");
			const homePath = home === "missing" ? join(root, "missing-home") : root;
			mkdirSync(join(root, "app", "runtime"), { recursive: true });
			mkdirSync(userDataPath);
			writeFileSync(runtimePath, "export {};\n");
			if (pendingInstall) {
				writeFileSync(
					join(userDataPath, "update-journal.json"),
					JSON.stringify({
						schemaVersion: 1,
						state: "pending",
						fromVersion: "0.0.1",
						toVersion: "0.0.2",
						startedAt: 1,
						log: [],
					}),
				);
			}
			const script = `
import { mock } from "bun:test";
const failure = ${JSON.stringify(failure)};
const updaterBroken = ${JSON.stringify(updater === "broken")};
const calls = [];
const cwd = {};
let splashText = null;
const listeners = [];
mock.module("@thinkrail/shared/shellEnv", () => ({
  resolveShellEnv: async () => {
    calls.push("shell-env");
    cwd.shellEnv = process.cwd();
  },
}));
mock.module(${JSON.stringify(runtimePath)}, () => {
  cwd.runtime = process.cwd();
  return {
    startDesktopHost: async (options) => {
      if (typeof options.openExternal !== "function") throw new Error("missing packaged opener");
      calls.push("host");
      cwd.host = process.cwd();
      cwd.child = Bun.spawnSync([process.execPath, "-e", "process.stdout.write(process.cwd())"]).stdout.toString();
      if (failure === "boot") throw new Error("boot failed");
      return { port: 12345, ownerToken: "owner-token", server: { startAttributionClaim: () => calls.push("claim-ready"), shutdown: async () => {
        calls.push("shutdown-start");
        await Bun.sleep(10);
        calls.push("shutdown-end");
      } } };
    },
  };
});
const updateInfo = { version: "0.0.1", hash: "abc", updateAvailable: false, updateReady: false, error: "" };
mock.module(${JSON.stringify(join(desktopDir, "src/deepLinkBootstrap.ts"))}, () => ({
  deliverDeepLinkWhenReady: () => {},
}));
mock.module("electrobun/main", () => ({
  default: {
    app: { isPackaged: true },
    events: { on: (name, callback) => {
      if (name !== "before-quit") throw new Error("unexpected subscription");
      calls.push("listener");
      if (failure === "listener") throw new Error("listener failed");
      listeners.push(callback);
    } },
  },
  ApplicationMenu: { setApplicationMenu() {}, on() {} },
  BrowserView: {},
  BrowserWindow: class {
    constructor(options) {
      calls.push("splash");
      splashText = decodeURIComponent(options.url);
      this.webview = { on: (event, listener) => event === "dom-ready" && listener() };
    }
    center() {}
    on() {}
    hide() {
      calls.push("splash-hidden");
    }
    close() {
      calls.push("splash-closed");
    }
  },
  PATHS: { RESOURCES_FOLDER: ${JSON.stringify(root)}, VIEWS_FOLDER: ${JSON.stringify(root)} },
  Updater: {
    getLocalInfo: async () => {
      calls.push("updates");
      cwd.updates = process.cwd();
      if (updaterBroken) throw new Error("update metadata failed");
      return { identifier: "ai.thinkrail.app", channel: "canary", version: "0.0.1", hash: "abc", baseUrl: "https://example.invalid/u", name: "ThinkRail-canary" };
    },
    updateInfo: () => updateInfo,
    onStatusChange: () => {},
    checkForUpdate: async () => updateInfo,
    downloadUpdate: async () => {},
    applyUpdate: async () => {},
  },
  Utils: {
    paths: { get userData() {
      cwd.userData ??= process.cwd();
      return ${JSON.stringify(userDataPath)};
    } },
    showMessageBox: async () => {
      calls.push("dialog");
      throw new Error("dialog failed");
    },
    quit: () => {
      const event = { response: undefined };
      for (const listener of listeners) listener(event);
      calls.push(event.response?.allow === false ? "quit-vetoed" : "quit");
    },
  },
}));
try { await import("./src/index.ts"); } catch (error) {
  if (!(error instanceof Error) || error.message !== "dialog failed") throw error;
}
console.log(JSON.stringify({ calls, cwd, splashText }));
`;
			const result = Bun.spawnSync([process.execPath, "--eval", script], {
				cwd: desktopDir,
				env: {
					...process.env,
					HOME: homePath,
					USERPROFILE: homePath,
					THINKRAIL_DESKTOP_USER_DATA: userData === "override" ? userDataPath : undefined,
					BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
					NODE_ENV: "test",
				},
				stdout: "pipe",
				stderr: "pipe",
			});
			expect(result.exitCode).toBe(0);
			expect(existsSync(homePath)).toBe(home === "present");
			const run = JSON.parse(result.stdout.toString()) as {
				calls: string[];
				cwd: Record<string, string>;
				splashText: string | null;
			};
			expect(run.splashText).toContain(
				pendingInstall ? "Finishing update to 0.0.2…" : "Starting ThinkRail…",
			);
			expect(run.calls).toEqual([
				"updates",
				"shell-env",
				"splash",
				"host",
				...(failure === "listener" ? ["listener"] : []),
				"splash-hidden",
				"dialog",
				...(failure === "listener" ? ["shutdown-start", "shutdown-end"] : []),
				"quit",
			]);
			const launchDir = normalizePath(desktopDir);
			const childDir = home === "missing" ? launchDir : normalizePath(root);
			expect(normalizeCwds(run.cwd)).toEqual({
				...(userData === "getter" ? { userData: launchDir } : {}),
				updates: launchDir,
				shellEnv: childDir,
				runtime: childDir,
				host: childDir,
				child: childDir,
			});
			expect(result.stderr.toString().includes("updates are off for this run")).toBe(
				updater === "broken",
			);
			if (pendingInstall) {
				const journal = JSON.parse(
					readFileSync(join(userDataPath, "update-journal.json"), "utf8"),
				) as {
					state: string;
					result?: { outcome: string; fromVersion: string; toVersion: string };
				};
				if (updater === "broken") {
					expect(journal).toMatchObject({
						state: "resolved",
						result: { outcome: "unreported", fromVersion: "0.0.1", toVersion: "0.0.2" },
					});
				} else {
					expect(journal.state).toBe("pending");
				}
			}
			expect(result.stderr.toString().includes("could not leave the app bundle")).toBe(
				home === "missing",
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}
