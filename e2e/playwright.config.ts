import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { toolHomeEnv } from "@thinkrail/shared/toolHomes";
import { assertCentralPlaywrightRunner } from "./agentRunPlan";
import {
	CENTRAL_STUB_READ_ONLY_ENV,
	isRealCentralE2e,
	REAL_CENTRAL_E2E_ENV,
} from "./fixtures/centralAgent";
import {
	executableOnPath,
	hermeticE2ePath,
	hermeticE2eShell,
	resolveBunExecutable,
} from "./fixtures/executables";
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
	E2E_PORT,
	E2E_PUSH_OUTBOX,
	E2E_SPEECH_MANIFEST,
	SEPARATE_SUITES,
} from "./fixtures/paths";
import { REAL_SPEECH_E2E_ENV } from "./fixtures/speech";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const staticDir = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
// Per-worktree derived port (e2e/fixtures/paths.ts) — parallel worktrees (this product's own working
// model) run their suites concurrently without fighting over one port, zero config; the dev host
// (24242) stays clear. Slot clashes are auto-arbitrated by an atomic claim registry
// (e2e/fixtures/portBlock.ts). Supersedes the manual THINKRAIL_E2E_PORT knob
// (THINKRAIL_E2E_PORT_BASE pins the whole per-worktree block explicitly when ever needed).
const PORT = E2E_PORT;
const centralMode = isRealCentralE2e();
assertCentralPlaywrightRunner(process.env, process.argv);
const bunExecutable = resolveBunExecutable();
const hostPath = hermeticE2ePath(E2E_FAKE_BIN_DIR);
if (executableOnPath(hostPath, "pi")) throw new Error("e2e host PATH must not contain pi");
const hostCommand =
	process.env.THINKRAIL_E2E_SKIP_BUILD === "1"
		? `${JSON.stringify(bunExecutable)} packages/server/src/dev.ts`
		: `${JSON.stringify(bunExecutable)} run build:e2e && ${JSON.stringify(bunExecutable)} packages/server/src/dev.ts`;
export default defineConfig({
	testDir: ".",
	// The headless workflow-test suite has its own config (e2e/playwright.workflows.config.ts) — no browser,
	// no webServer; `bun run test:workflows`. Never picked up by the browser suites.
	testIgnore: SEPARATE_SUITES,
	...(centralMode ? { grep: /@agent/ } : { grepInvert: /@agent/ }),
	// One worker owns one stateful host; the shard runner deals tests to lanes through test lists.
	workers: 1,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	timeout: 30_000,
	reporter: process.env.CI
		? [
				["github"],
				["html", { open: "never", outputFolder: "../playwright-report" }],
				["./flakyReporter.ts", { outputFolder: "../playwright-report" }],
			]
		: "list",
	outputDir: "../test-results",
	globalSetup: "./global-setup.ts",
	globalTeardown: "./global-teardown.ts",
	use: {
		baseURL: `http://localhost:${PORT}`,
		storageState: E2E_OWNER_STORAGE_STATE,
		trace: "on-first-retry",
	},
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{
			name: "webkit",
			use: { ...devices["Desktop Safari"] },
			testMatch:
				/(?:^|[\\/])(?:ask-user-question|ask-previews|ask-keyboard|plan-ask|settings-keyboard|settings-search|settings-tree|panel-sections|keyboard-toolbars)\.spec\.ts$/,
		},
	],
	// Self-contained: build the web app, boot the host on an isolated port + state dir, and tear it all
	// down after. `bun run e2e` needs nothing else running.
	webServer: {
		command: hostCommand,
		cwd: rootDir,
		url: `http://localhost:${PORT}/health`,
		reuseExistingServer: false,
		timeout: 120_000,
		env: {
			THINKRAIL_PORT: String(PORT),
			THINKRAIL_STATIC_DIR: staticDir,
			THINKRAIL_DATA_DIR: E2E_DATA_DIR,
			...OWNER_TOKEN_HOST_ENV,
			DISPLAY: "",
			WAYLAND_DISPLAY: "",
			// Stub the host's native directory picker so "Open project" is drivable headlessly. It names a
			// control *file* (seeded to the git fixture in globalSetup); a test can rewrite it to hand the
			// picker a different folder (e.g. a non-git one) without restarting the shared host.
			THINKRAIL_PICK_DIR: E2E_PICK_DIR_POINTER,
			// Browse reads a lane-local catalog file instead of thinkrail.ai; a test writes or deletes it.
			THINKRAIL_EXTENSION_CATALOG_URL: E2E_EXTENSION_CATALOG_URL,
			// The host's installed-font list, read from this file per request instead of the OS font service.
			THINKRAIL_INSTALLED_FONTS: E2E_INSTALLED_FONTS,
			// Web Push goes to a fake push service that records each push as a file here (packages/server/src/dev.ts).
			THINKRAIL_E2E_PUSH_OUTBOX: E2E_PUSH_OUTBOX,
			// Voice input installs from a local fake engine and tiny model, never NVIDIA's servers —
			// except in the opt-in real-engine run (voice-input.real.spec.ts).
			...(process.env[REAL_SPEECH_E2E_ENV] === "1"
				? {}
				: { THINKRAIL_SPEECH_MANIFEST: E2E_SPEECH_MANIFEST }),
			// Force the New-Workspace dialog's `gh` probe to "Not connected" so the suite is deterministic
			// regardless of the dev machine's real `gh` auth — and exercises the offline/local-branch degrade path.
			THINKRAIL_GH_OFFLINE: "1",
			// Keep cross-agent personal skill aliases away from the developer's real homes/overrides.
			...toolHomeEnv(E2E_HOME_DIR),
			PI_CODING_AGENT_DIR: E2E_PI_AGENT_DIR,
			// Keep the suite hermetic: `model.list` fires a detached pi.dev catalog refresh (issue #98) that
			// must never leave the machine in tests — PI_OFFLINE is pi's own convention and our guard honors it.
			PI_OFFLINE: "1",
			// Lane-local `air` + `code` stubs: deterministic and safe under process-level sharding.
			PATH: hostPath,
			SHELL: hermeticE2eShell(E2E_FAKE_BIN_DIR),
			CENTRAL_STUB_STATE: E2E_CENTRAL_STATE,
			CENTRAL_STUB_LOG: E2E_CENTRAL_LOG,
			CENTRAL_STUB_EXTENSION_SOURCE: E2E_CENTRAL_EXTENSION_SOURCE,
			CENTRAL_STUB_BAD_EXTENSION_SOURCE: E2E_CENTRAL_BAD_EXTENSION_SOURCE,
			...(centralMode
				? {
						[REAL_CENTRAL_E2E_ENV]: "1",
						[CENTRAL_STUB_READ_ONLY_ENV]: "1",
					}
				: {}),
			// Where the stub `code` appends each invocation's argv, so a test can assert "Open in VS Code"
			// actually launched with the right worktree path.
			THINKRAIL_E2E_EDITOR_LOG: E2E_EDITOR_LOG,
			// Register a deterministic fake OAuth provider (`e2e-oauth`) so the in-app login flow is drivable
			// end-to-end without a real provider/browser (see packages/server/src/dev.ts).
			THINKRAIL_E2E_FAKE_OAUTH: centralMode ? "0" : "1",
			CI: "1",
		},
	},
});
