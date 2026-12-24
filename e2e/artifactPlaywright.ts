import { devices, type PlaywrightTestConfig } from "@playwright/test";
import { toolHomeEnv } from "@thinkrail/shared/toolHomes";
import { executableOnPath, hermeticE2ePath, hermeticE2eShell } from "./fixtures/executables";
import { OWNER_TOKEN_HOST_ENV } from "./fixtures/owner";
import {
	E2E_CENTRAL_BAD_EXTENSION_SOURCE,
	E2E_CENTRAL_EXTENSION_SOURCE,
	E2E_CENTRAL_LOG,
	E2E_CENTRAL_STATE,
	E2E_DATA_DIR,
	E2E_EDITOR_LOG,
	E2E_EXTENSION_CATALOG_URL,
	E2E_FAKE_BIN_DIR,
	E2E_HOME_DIR,
	E2E_INSTALLED_FONTS,
	E2E_OWNER_STORAGE_STATE,
	E2E_PI_AGENT_DIR,
	E2E_PICK_DIR_POINTER,
	E2E_SPEECH_MANIFEST,
	SEPARATE_SUITES,
} from "./fixtures/paths";

export function artifactHostEnvironment(cacheDir: string): Record<string, string> {
	const hostPath = hermeticE2ePath(E2E_FAKE_BIN_DIR);
	if (executableOnPath(hostPath, "pi")) {
		throw new Error("artifact e2e host PATH must not contain pi");
	}
	return {
		THINKRAIL_DATA_DIR: E2E_DATA_DIR,
		...OWNER_TOKEN_HOST_ENV,
		XDG_CACHE_HOME: cacheDir,
		THINKRAIL_PICK_DIR: E2E_PICK_DIR_POINTER,
		THINKRAIL_INSTALLED_FONTS: E2E_INSTALLED_FONTS,
		THINKRAIL_EXTENSION_CATALOG_URL: E2E_EXTENSION_CATALOG_URL,
		THINKRAIL_SPEECH_MANIFEST: E2E_SPEECH_MANIFEST,
		THINKRAIL_GH_OFFLINE: "1",
		...toolHomeEnv(E2E_HOME_DIR),
		PI_CODING_AGENT_DIR: E2E_PI_AGENT_DIR,
		PI_OFFLINE: "1",
		PATH: hostPath,
		SHELL: hermeticE2eShell(E2E_FAKE_BIN_DIR),
		CENTRAL_STUB_STATE: E2E_CENTRAL_STATE,
		CENTRAL_STUB_LOG: E2E_CENTRAL_LOG,
		CENTRAL_STUB_EXTENSION_SOURCE: E2E_CENTRAL_EXTENSION_SOURCE,
		CENTRAL_STUB_BAD_EXTENSION_SOURCE: E2E_CENTRAL_BAD_EXTENSION_SOURCE,
		THINKRAIL_E2E_EDITOR_LOG: E2E_EDITOR_LOG,
		CI: "1",
	};
}

export function artifactPlaywrightConfig(
	name: "binary" | "desktop",
	baseURL: string,
	managedFixtures: boolean,
): PlaywrightTestConfig {
	return {
		testDir: ".",
		testIgnore: SEPARATE_SUITES,
		grepInvert: /@agent|@dev-seam/,
		fullyParallel: true,
		workers: 1,
		forbidOnly: !!process.env.CI,
		retries: process.env.CI ? 1 : 0,
		timeout: 30_000,
		reporter: process.env.CI
			? [
					["github"],
					["html", { open: "never", outputFolder: `../playwright-report-${name}` }],
					["./flakyReporter.ts", { outputFolder: `../playwright-report-${name}` }],
				]
			: "list",
		outputDir: `../test-results-${name}`,
		...(managedFixtures
			? {
					globalSetup: "./global-setup.ts",
					globalTeardown: "./global-teardown.ts",
				}
			: {}),
		use: {
			baseURL,
			storageState: E2E_OWNER_STORAGE_STATE,
			trace: "on-first-retry",
		},
		projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	};
}
