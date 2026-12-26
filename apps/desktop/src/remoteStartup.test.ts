import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { profileStatePaths, remoteBackendProfileId } from "./launchTarget";

const desktopDir = resolve(import.meta.dir, "..");

test("a --host/--port launch dials the remote origin without booting a local host", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-desktop-remote-"));
	try {
		const userData = join(root, "user-data");
		const viewsRoot = join(root, "views");
		const runtimeDir = join(root, "runtime", "app", "runtime");
		mkdirSync(userData, { recursive: true });
		mkdirSync(join(viewsRoot, "preload"), { recursive: true });
		mkdirSync(runtimeDir, { recursive: true });
		writeFileSync(join(viewsRoot, "preload", "index.js"), "// preload\n");
		writeFileSync(join(runtimeDir, "server-runtime.ts"), "export {};\n");

		const origin = "http://10.0.0.7:24242";
		const profileId = remoteBackendProfileId(origin);
		const remoteState = profileStatePaths(userData, profileId);
		mkdirSync(join(remoteState.routes, ".."), { recursive: true });
		writeFileSync(
			remoteState.routes,
			JSON.stringify({
				version: 1,
				routes: { [`${profileId}:main`]: "#/v1/remote-route" },
			}),
		);
		writeFileSync(remoteState.pageZoom, JSON.stringify({ version: 1, zoom: 1.5 }));
		writeFileSync(
			remoteState.nativeLabels,
			JSON.stringify({
				"desktop.splash.connecting": "Remote Connecting",
				"desktop.dialog.quit": "Remote Quit",
			}),
		);
		writeFileSync(
			join(userData, "routes.json"),
			JSON.stringify({ version: 1, routes: { "local:main": "#/v1/local-route" } }),
		);
		writeFileSync(join(userData, "page-zoom.json"), JSON.stringify({ version: 1, zoom: 0.75 }));
		const localLabelsPath = join(userData, "native-labels.json");
		const localLabels = JSON.stringify({
			"desktop.menu.edit": "Local Edit",
			"desktop.splash.connecting": "Local Connecting",
		});
		writeFileSync(localLabelsPath, localLabels);

		const script = `
import { mock } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const calls = [];
const windows = [];
const zoomWrites = [];
const handlers = new Map();
let rpcConfig;
process.argv = ["bun", "entry.ts", "--host", "10.0.0.7", "--port", "24242"];
globalThis.fetch = async (input) => {
  calls.push("fetch:" + String(input));
  return new Response("ok", { status: 200 });
};
globalThis.WebSocket = class {
  constructor(url) {
    calls.push("ws");
    this.url = url;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    queueMicrotask(() => {
      this.onmessage?.({ data: JSON.stringify({ channel: "server.welcome", data: { protocolVersion: 148 } }) });
    });
  }
  close() {}
};
mock.module("@thinkrail/shared/shellEnv", () => ({
  resolveShellEnv: async () => {
    calls.push("shell-env");
  },
}));
mock.module(${JSON.stringify(join(runtimeDir, "server-runtime.ts"))}, () => {
  calls.push("runtime");
  return { startDesktopHost: async () => { calls.push("host"); throw new Error("must not boot"); } };
});
mock.module(${JSON.stringify(join(desktopDir, "src/deepLinkBootstrap.ts"))}, () => ({
  deliverDeepLinkWhenReady: () => {},
}));
class MockWindow {
  constructor(options) {
    this.options = options;
    this.ptr = null;
    this.webview = {
      id: 7,
      on: (event, listener) => {
        if (event === "dom-ready") listener();
      },
      executeJavascript: () => {},
    };
    const preload = typeof options.preload === "string" ? options.preload : "";
    const embeddedHost = preload.includes(
      '__THINKRAIL_INITIAL_EMBEDDED_HOST__", { value: JSON.parse("true")'
    )
      ? true
      : preload.includes(
          '__THINKRAIL_INITIAL_EMBEDDED_HOST__", { value: JSON.parse("false")'
        )
        ? false
        : null;
    windows.push({
      url: options.url,
      navigationRules: options.navigationRules ?? null,
      embeddedHost,
    });
    calls.push(options.url.startsWith("data:") ? "splash" : "main-window");
  }
  center() {}
  on() {}
  hide() {}
  close() {}
  show() {}
  activate() {}
  unminimize() {}
  minimize() {}
  maximize() {}
  unmaximize() {}
  requestClose() {}
  isMinimized() { return false; }
  isMaximized() { return false; }
  isFullScreen() { return false; }
  setPageZoom(zoom) { zoomWrites.push(zoom); }
  getPageZoom() { return 1; }
}
const updateInfo = { version: "0.0.1", hash: "abc", updateAvailable: false, updateReady: false, error: "" };
mock.module("electrobun/main", () => ({
  default: {
    app: { isPackaged: true },
    events: {
      on: (name, handler) => {
        const list = handlers.get(name) ?? [];
        list.push(handler);
        handlers.set(name, list);
      },
      off: (name, handler) => {
        const list = handlers.get(name) ?? [];
        handlers.set(name, list.filter((item) => item !== handler));
      },
    },
  },
  ApplicationMenu: { setApplicationMenu() {}, on() {} },
  BrowserView: {
    defineRPC: (config) => {
      rpcConfig = config;
      return {
        send: new Proxy({}, { get: () => () => {} }),
      };
    },
  },
  BrowserWindow: MockWindow,
  PATHS: { RESOURCES_FOLDER: ${JSON.stringify(root)}, VIEWS_FOLDER: ${JSON.stringify(viewsRoot)} },
  Updater: {
    getLocalInfo: async () => ({ identifier: "ai.thinkrail.app", channel: "canary", version: "0.0.1", hash: "abc", baseUrl: "https://example.invalid/u", name: "ThinkRail-canary" }),
    updateInfo: () => updateInfo,
    onStatusChange: () => {},
    checkForUpdate: async () => updateInfo,
    downloadUpdate: async () => {},
    applyUpdate: async () => {},
  },
  Utils: {
    paths: { userData: ${JSON.stringify(userData)} },
    showMessageBox: async () => {
      calls.push("dialog");
      return { response: 1 };
    },
    quit: () => { calls.push("quit"); },
    openExternal: () => {},
    showNotification: () => {},
    clipboardAvailableFormats: () => [],
    clipboardReadImage: () => null,
    clipboardReadText: () => null,
  },
}));
await import("./src/index.ts");
rpcConfig.handlers.messages.menuLabelsChanged({
  labels: { "desktop.menu.edit": "Fernbearbeiten" },
});
console.log(JSON.stringify({ calls, windows, zoomWrites }));
`;
		const result = Bun.spawnSync([process.execPath, "--eval", script], {
			cwd: desktopDir,
			env: {
				...process.env,
				HOME: root,
				USERPROFILE: root,
				THINKRAIL_DESKTOP_USER_DATA: userData,
				BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
				NODE_ENV: "test",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.stderr.toString()).toBe("");
		expect(result.exitCode).toBe(0);
		const run = JSON.parse(result.stdout.toString()) as {
			calls: string[];
			windows: Array<{
				url: string;
				navigationRules: string | null;
				embeddedHost: boolean | null;
			}>;
			zoomWrites: number[];
		};
		expect(run.calls).toEqual(["splash", `fetch:${origin}/`, "ws", "main-window"]);
		const splash = run.windows.find((window) => window.url.startsWith("data:"));
		const splashHtml = decodeURIComponent(
			splash?.url.slice((splash?.url.indexOf(",") ?? 0) + 1) ?? "",
		);
		expect(splashHtml).toContain("Remote Connecting");
		const main = run.windows.find((window) => !window.url.startsWith("data:"));
		expect(main?.url).toBe(`${origin}/#/v1/remote-route`);
		expect(main?.navigationRules).toContain(`${origin}/*`);
		expect(main?.navigationRules).not.toContain("127.0.0.1");
		expect(main?.embeddedHost).toBe(false);
		expect(run.zoomWrites).toContain(1.5);
		expect(run.zoomWrites).not.toContain(0.75);
		expect(JSON.parse(readFileSync(remoteState.routes, "utf8")).routes[`${profileId}:main`]).toBe(
			"#/v1/remote-route",
		);
		expect(readFileSync(localLabelsPath, "utf8")).toBe(localLabels);
		const remoteLabels = JSON.parse(readFileSync(remoteState.nativeLabels, "utf8")) as Record<
			string,
			string
		>;
		expect(remoteLabels["desktop.menu.edit"]).toBe("Fernbearbeiten");
		expect(remoteLabels["desktop.dialog.quit"]).toBe("Quit");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
