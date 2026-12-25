import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { laneFolder } from "./artifactLanes";
import { resolveBunExecutable } from "./fixtures/executables";
import base from "./playwright.config";

const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error("unbundled config expects one e2e webServer");

const reportFolder = laneFolder("../playwright-report");

export default defineConfig({
	...base,
	outputDir: laneFolder("../test-results"),
	...(process.env.CI
		? {
				reporter: [
					["github"],
					["html", { open: "never", outputFolder: reportFolder }],
					["./flakyReporter.ts", { outputFolder: reportFolder }],
				],
			}
		: {}),
	testIgnore: [],
	testMatch: [
		"unbundled/*.spec.ts",
		"hint-mode.spec.ts",
		"session-insights.spec.ts",
		"visualize.spec.ts",
		"ask-user-question.spec.ts",
		"ask-previews.spec.ts",
		"ask-keyboard.spec.ts",
		"plan-ask.spec.ts",
		"next-steps.spec.ts",
		"artifacts.spec.ts",
		"markdown-mermaid.spec.ts",
	],
	// WebKit is the macOS desktop app's engine: the merged cascade and the card's focus must hold there too.
	projects: [
		{ name: "chromium", use: { ...devices["Desktop Chrome"] } },
		{
			name: "webkit",
			use: { ...devices["Desktop Safari"] },
			testMatch: [
				"unbundled/*.spec.ts",
				"session-insights.spec.ts",
				"ask-*.spec.ts",
				"plan-ask.spec.ts",
			],
			// Its hover-away step is flaky in WebKit with the ordinary build too.
			grepInvert: [/@agent/, /the palette opens Insights on Sessions/],
		},
	],
	webServer: {
		...server,
		command: `${JSON.stringify(resolveBunExecutable())} e2e/fixtures/unbundledHost.mjs`,
		env: {
			...server.env,
			THINKRAIL_STATIC_DIR: fileURLToPath(new URL("../apps/web/dist-unbundled", import.meta.url)),
		},
	},
});
