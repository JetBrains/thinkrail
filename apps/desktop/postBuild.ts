import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { channel, version } from "@thinkrail/shared/version";
import { windowsFileIdentity, windowsIconPath } from "@thinkrail/shared/windowsIdentity";
import { launcherMainJsPath, patchElectrobunLauncherArgv } from "./src/launcherArgvPatch";
import { brandWindowsExecutable } from "./src/windowsExecutableIdentity";

const desktopDir = import.meta.dir;

function bundlePath(): string {
	const buildDir = process.env.ELECTROBUN_BUILD_DIR;
	const appName = process.env.ELECTROBUN_APP_NAME;
	const buildEnvironment = process.env.ELECTROBUN_BUILD_ENV;
	if (!buildDir || !appName || !buildEnvironment) {
		throw new Error("postBuild requires build output metadata");
	}

	const bundleName = buildEnvironment === "stable" ? appName : `${appName}-${buildEnvironment}`;
	return join(buildDir, bundleName);
}

if (process.env.ELECTROBUN_OS === "macos") {
	const plist = join(`${bundlePath()}.app`, "Contents", "Info.plist");
	const result = spawnSync(
		"/usr/bin/plutil",
		[
			"-replace",
			"NSMicrophoneUsageDescription",
			"-string",
			"ThinkRail uses the microphone only while you dictate with voice input.",
			plist,
		],
		{ stdio: "inherit" },
	);
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`could not set microphone usage in ${plist}`);
}

if (process.env.ELECTROBUN_OS === "win") {
	const bundleDir = bundlePath();
	const icon = readFileSync(windowsIconPath);
	const identity = windowsFileIdentity({ version, channel });
	for (const [path, originalFilename] of [
		[join(bundleDir, "bin", "bun.exe"), "bun.exe"],
		[join(bundleDir, "bin", "launcher.exe"), "launcher.exe"],
		[join(bundleDir, "Resources", "uninstall"), "uninstall.exe"],
	] as const) {
		try {
			writeFileSync(
				path,
				brandWindowsExecutable(readFileSync(path), icon, identity, originalFilename),
			);
		} catch (error) {
			throw new Error(`could not brand Windows executable ${path}`, { cause: error });
		}
	}
	console.log(`branded Windows executables as ${identity.productName} ${identity.fileVersion}`);
}

if (!process.env.ELECTROBUN_WRAPPER_BUNDLE_PATH) {
	const mainJs = launcherMainJsPath(bundlePath(), process.env.ELECTROBUN_OS ?? "");
	try {
		writeFileSync(mainJs, patchElectrobunLauncherArgv(readFileSync(mainJs, "utf8")));
	} catch (error) {
		throw new Error(`could not patch Electrobun launcher arguments in ${mainJs}`, {
			cause: error,
		});
	}
}

rmSync(join(desktopDir, ".stage"), { recursive: true, force: true });
