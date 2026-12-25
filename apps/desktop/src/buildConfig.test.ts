import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { version } from "@thinkrail/shared/version";
import rootManifest from "../../../package.json";
import hutchConfig from "../hutch.config";
import manifest from "../package.json";

const desktopDir = resolve(import.meta.dir, "..");

function loadConfig(
	os: string,
	channel: string,
	signing = "",
	settings: Record<string, string> = {},
) {
	const result = Bun.spawnSync(
		[
			process.execPath,
			"--eval",
			'const { default: config } = await import("./electrobun.config.ts"); console.log(JSON.stringify(config));',
		],
		{
			cwd: desktopDir,
			env: {
				...process.env,
				ELECTROBUN_OS: os,
				ELECTROBUN_BUILD_ENV: channel,
				THINKRAIL_RELEASE_SIGNING: signing,
				...settings,
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return JSON.parse(result.stdout.toString());
}

test("selects real Bun and preserves the physical runtime resources without retired v1 fields", () => {
	const config = loadConfig("macos", "dev");
	expect(config.app).toEqual({
		name: "ThinkRail",
		identifier: "ai.thinkrail.app",
		version,
		urlSchemes: ["thinkrail"],
	});
	expect(config.runtime).toEqual({ exitOnLastWindowClosed: true });
	expect(config.release).toEqual({ baseUrl: "https://updates.thinkrail.ai", generatePatch: false });
	expect(config.build).toMatchObject({
		mainProcess: "bun",
		bun: { entrypoint: "src/entry.ts", version: rootManifest.packageManager.replace(/^bun@/, "") },
		views: { preload: { entrypoint: "src/preload.ts", format: "iife" } },
		copy: { "../web/dist": "views/web", ".stage/runtime": "runtime" },
		mac: { bundleCEF: false, icons: "../../packages/shared/assets/icon.iconset" },
		linux: { bundleCEF: false, icon: "../../packages/shared/assets/icon.png" },
		win: { bundleCEF: false, icon: "../../packages/shared/assets/icon.ico" },
	});
	expect(config.build.win).not.toHaveProperty("autoGrantPermissions");
	expect(config.scripts).toEqual({ preBuild: "preBuild.ts", postBuild: "postBuild.ts" });
	expect(config.build).not.toHaveProperty("bunVersion");
	expect(config.build).not.toHaveProperty("useAsar");
});

test("only native channel builds explicitly opted into release signing use signing settings", () => {
	for (const config of [
		loadConfig("macos", "stable"),
		loadConfig("win", "canary", "true"),
		loadConfig("macos", "dev", "1"),
		loadConfig("win", "dev", "1"),
		loadConfig("linux", "stable", "1"),
	]) {
		expect(config.build.mac.codesign).not.toBe(true);
		expect(config.build.mac.notarize).not.toBe(true);
		expect(config.build.mac.bundleMode).not.toBe("expanded");
		expect(config.build.win.codesign).not.toBe(true);
		expect(config.build.win.signing).toBeUndefined();
	}
});

test("macOS signs the expanded app with a boolean microphone entitlement", () => {
	const config = loadConfig("macos", "canary", "1");
	expect(config.build.mac).toMatchObject({
		bundleMode: "expanded",
		codesign: true,
		notarize: true,
		createDmg: true,
		entitlements: { "com.apple.security.device.audio-input": true },
	});
	expect(config.build.win.signing).toBeUndefined();
	expect(config.scripts.postBuild).toBe("postBuild.ts");
	expect(config.scripts.postWrap).toBeUndefined();
	expect(loadConfig("macos", "canary").scripts.postWrap).toBe("postBuild.ts");
});

test("Windows signing requires the Azure account, profile, endpoint and SignTool plugin", () => {
	const settings = {
		ELECTROBUN_AZURE_SIGNING_ENDPOINT: "https://example.com",
		ELECTROBUN_AZURE_SIGNING_ACCOUNT: "account",
		ELECTROBUN_AZURE_SIGNING_PROFILE: "profile",
		ELECTROBUN_WINDOWS_SIGNING_DLIB: "C:/signing/plugin.dll",
	};
	const config = loadConfig("win", "stable", "1", settings);
	expect(config.build.mac.codesign).not.toBe(true);
	expect(config.build.win).toMatchObject({
		codesign: true,
		signing: {
			provider: "azure",
			endpoint: settings.ELECTROBUN_AZURE_SIGNING_ENDPOINT,
			accountName: settings.ELECTROBUN_AZURE_SIGNING_ACCOUNT,
			certificateProfileName: settings.ELECTROBUN_AZURE_SIGNING_PROFILE,
			dlibPath: settings.ELECTROBUN_WINDOWS_SIGNING_DLIB,
		},
	});
	for (const key of Object.keys(settings)) {
		expect(() => loadConfig("win", "stable", "1", { ...settings, [key]: "" })).toThrow(
			`Windows release signing requires ${key}`,
		);
	}
});

test("generated server runtime threads the opener and desktop proxies explicit readiness", () => {
	const source = readFileSync(resolve(desktopDir, "preBuild.ts"), "utf8");
	expect(source).toContain("options.openExternal ? { openExternal: options.openExternal } : {}");
	const runtimeContract = readFileSync(resolve(desktopDir, "src/serverRuntime.ts"), "utf8");
	expect(runtimeContract).toContain("startAttributionClaim(): void");
	const launcher = readFileSync(resolve(desktopDir, "src/index.ts"), "utf8");
	expect(launcher).toContain('mainWindow.webview.on("dom-ready"');
	expect(launcher).toContain("host.server.startAttributionClaim()");
	const postBuild = readFileSync(resolve(desktopDir, "postBuild.ts"), "utf8");
	expect(postBuild).toContain("patchElectrobunLauncherArgv");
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
	expect(manifest.devDependencies.electrobun).toBe("2.0.8");
	expect(manifest.dependencies).not.toHaveProperty("electrobun");
	expect(hutchConfig).toEqual({ packageManager: "bun" });
});
