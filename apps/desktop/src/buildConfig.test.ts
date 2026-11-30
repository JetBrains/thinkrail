import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { version } from "@thinkrail/shared/version";
import rootManifest from "../../../package.json";
import hutchConfig from "../hutch.config";
import manifest from "../package.json";
import { FORK_UPDATE_BASE_URL, windowsQualificationFeed } from "../windowsUpdateConfig";

const desktopDir = resolve(import.meta.dir, "..");

test("unqualified releases stay disabled and only disposable Windows qualification builds select the fixed feed", () => {
	expect(windowsQualificationFeed("win32", undefined)).toBe("");
	expect(windowsQualificationFeed("darwin", "1")).toBe("");
	expect(windowsQualificationFeed("linux", "1")).toBe("");
	expect(windowsQualificationFeed("win32", "https://attacker.test")).toBe("");
	expect(windowsQualificationFeed("win32", "1")).toBe(FORK_UPDATE_BASE_URL);
});

test("selects real Bun and preserves the physical runtime resources without retired v1 fields", () => {
	const result = Bun.spawnSync(
		[
			process.execPath,
			"--eval",
			'const { default: config } = await import("./electrobun.config.ts"); console.log(JSON.stringify(config));',
		],
		{
			cwd: desktopDir,
			env: process.env,
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	expect(result.exitCode).toBe(0);
	const config = JSON.parse(result.stdout.toString());
	expect(config.app).toEqual({
		name: "oh-my-thinkrail",
		identifier: "ai.thinkrail.app",
		version,
		urlSchemes: ["thinkrail"],
	});
	expect(config.runtime).toEqual({ exitOnLastWindowClosed: true });
	expect(config.release).toEqual({ baseUrl: "", generatePatch: false });
	expect(config.build).toMatchObject({
		mainProcess: "bun",
		bun: { entrypoint: "src/entry.ts", version: rootManifest.packageManager.replace(/^bun@/, "") },
		views: { preload: { entrypoint: "src/preload.ts", format: "iife" } },
		copy: { "../web/dist": "views/web", ".stage/runtime": "runtime" },
		mac: { bundleCEF: false, icons: "../../packages/shared/assets/icon.iconset" },
		linux: { bundleCEF: false, icon: "../../packages/shared/assets/icon.png" },
		win: { bundleCEF: false, icon: "../../packages/shared/assets/icon.ico" },
	});
	expect(config.scripts).toEqual({ preBuild: "preBuild.ts", postBuild: "postBuild.ts" });
	expect(config.build).not.toHaveProperty("bunVersion");
	expect(config.build).not.toHaveProperty("useAsar");
});

test("generated server runtime threads the opener and desktop proxies explicit readiness", () => {
	const source = readFileSync(resolve(desktopDir, "preBuild.ts"), "utf8");
	expect(source).toContain("options.openExternal ? { openExternal: options.openExternal } : {}");
	const runtimeContract = readFileSync(resolve(desktopDir, "src/serverRuntime.ts"), "utf8");
	expect(runtimeContract).toContain("startAttributionClaim(): void");
	const launcher = readFileSync(resolve(desktopDir, "src/index.ts"), "utf8");
	expect(launcher).toContain('mainWindow.webview.on("dom-ready"');
	expect(launcher).toContain("host.server.startAttributionClaim()");
});

test("the desktop entry installs the deep-link bootstrap before the launcher", () => {
	const entry = readFileSync(resolve(desktopDir, "src/entry.ts"), "utf8");
	const renderer = entry.indexOf('import "./linuxWebKitRenderer";');
	const bootstrap = entry.indexOf('import "./deepLinkBootstrap";');
	const launcher = entry.indexOf('import "./index";');
	expect(renderer).toBeGreaterThanOrEqual(0);
	expect(bootstrap).toBeGreaterThan(renderer);
	expect(launcher).toBeGreaterThan(bootstrap);
});

test("uses the exact npm bootstrap pin while Bun owns the workspace dependency graph", () => {
	expect(manifest.devDependencies.electrobun).toBe("2.0.5");
	expect(manifest.dependencies).not.toHaveProperty("electrobun");
	expect(hutchConfig).toEqual({ packageManager: "bun" });
});
