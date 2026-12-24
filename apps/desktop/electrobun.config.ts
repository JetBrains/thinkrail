import { version } from "@thinkrail/shared/version";
import type { ElectrobunConfig } from "electrobun";

// Hutch reads `build.bun.version` like the other toolchain versions, but ElectrobunConfig does not type
// it, so the literal is kept out of the excess-property check. It must match the root packageManager pin.
const bun = { entrypoint: "src/entry.ts", version: "1.4.4" };

const { ELECTROBUN_BUILD_ENV: channel, ELECTROBUN_OS: os } = process.env;
const channelBuild = channel === "canary" || channel === "stable";
const signing = channelBuild && process.env.THINKRAIL_RELEASE_SIGNING === "1";
const signMac = signing && os === "macos";
const signWindows = signing && os === "win";

function signingSetting(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`Windows release signing requires ${name}`);
	return value;
}

export default {
	app: {
		name: "ThinkRail",
		identifier: "ai.thinkrail.app",
		version,
		urlSchemes: ["thinkrail"],
	},
	runtime: {
		exitOnLastWindowClosed: true,
	},
	release: {
		baseUrl: "https://updates.thinkrail.ai",
		generatePatch: false,
	},
	build: {
		mainProcess: "bun",
		bun,
		views: {
			preload: { entrypoint: "src/preload.ts", format: "iife" },
			shellPreload: { entrypoint: "src/shellPreload.ts", format: "iife" },
		},
		copy: {
			"../web/dist": "views/web",
			".stage/runtime": "runtime",
		},
		mac: {
			bundleCEF: false,
			icons: "../../packages/shared/assets/icon.iconset",
			entitlements: { "com.apple.security.device.audio-input": true },
			...(signMac && {
				bundleMode: "expanded" as const,
				codesign: true,
				notarize: true,
				createDmg: true,
			}),
		},
		linux: { bundleCEF: false, icon: "../../packages/shared/assets/icon.png" },
		win: {
			bundleCEF: false,
			icon: "../../packages/shared/assets/icon.ico",
			autoGrantPermissions: ["microphone"],
			...(signWindows && {
				codesign: true,
				signing: {
					provider: "azure" as const,
					endpoint: signingSetting("ELECTROBUN_AZURE_SIGNING_ENDPOINT"),
					accountName: signingSetting("ELECTROBUN_AZURE_SIGNING_ACCOUNT"),
					certificateProfileName: signingSetting("ELECTROBUN_AZURE_SIGNING_PROFILE"),
					dlibPath: signingSetting("ELECTROBUN_WINDOWS_SIGNING_DLIB"),
				},
			}),
		},
	},
	scripts: {
		preBuild: "preBuild.ts",
		postBuild: "postBuild.ts",
		...(channelBuild && os === "macos" && !signMac && { postWrap: "postBuild.ts" }),
	},
} satisfies ElectrobunConfig;
