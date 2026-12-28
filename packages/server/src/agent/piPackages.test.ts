import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	bumpPackageSwitchGeneration,
	isLoaderPolicyStale,
	packagePolicyKey,
	setDisabledExtensionsResolver,
} from "./extensions";
import { watchUserMcpConfig } from "./mcpSessions";
import {
	handlePiSettingsFileChanged,
	handleProjectPiSettingsChanged,
	piPackagesCatalog,
	primeProjectPiSettings,
	primeUserPiSettings,
	setPiPackagesPublisher,
} from "./piPackages";

describe("pi package settings changes", () => {
	let root: string;
	let agentDir: string;
	let settingsPath: string;
	const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
	let published = 0;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "thinkrail-pi-settings-watch-"));
		agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
		settingsPath = join(agentDir, "settings.json");
		process.env.PI_CODING_AGENT_DIR = agentDir;
		published = 0;
		setPiPackagesPublisher(() => {
			published += 1;
		});
	});
	afterEach(() => {
		setPiPackagesPublisher(null);
		if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	it("refreshes only on a semantic change to the resource declarations", () => {
		writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:a"], defaultModel: "x" }));
		primeUserPiSettings();
		const before = packagePolicyKey();

		writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:a"], defaultModel: "y" }));
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(false);
		expect(packagePolicyKey()).toBe(before);
		expect(published).toBe(0);

		writeFileSync(
			settingsPath,
			JSON.stringify({ packages: ["npm:a", "npm:b"], defaultModel: "y" }),
		);
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
		expect(packagePolicyKey()).not.toBe(before);
		expect(published).toBe(1);

		expect(handlePiSettingsFileChanged(settingsPath)).toBe(false);
		expect(published).toBe(1);

		writeFileSync(settingsPath, "{ not json");
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
	});

	it("reads a settings file that is not an object as declaring nothing, bad JSON as different", () => {
		writeFileSync(settingsPath, "{}");
		primeUserPiSettings();
		for (const content of ["[]", "null", "5", '"text"', "\uFEFF{}", '{"packages":null}']) {
			writeFileSync(settingsPath, content);
			expect(handlePiSettingsFileChanged(settingsPath)).toBe(false);
		}
		writeFileSync(settingsPath, '{"skills":[]}');
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
		writeFileSync(settingsPath, "null");
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
		writeFileSync(settingsPath, "nope");
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
	});

	it("marks an installed package a ThinkRail extension replaces while that extension is on", async () => {
		const extensionEntry = createRequire(import.meta.url).resolve(
			"@thinkrail/ext-session-insights/server",
		);
		const corePackage = dirname(
			createRequire(extensionEntry).resolve("@thinkrail/pi-session-insights/package.json"),
		);
		writeFileSync(settingsPath, JSON.stringify({ packages: [corePackage] }));
		let disabled = new Set<string>();
		setDisabledExtensionsResolver(() => disabled);
		try {
			const row = async () =>
				(await piPackagesCatalog({ projectTrusted: () => false }, new Set())).packages.find(
					(summary) => summary.name === "@thinkrail/pi-session-insights",
				);
			expect((await row())?.supersededBy).toEqual({
				name: "session-insights",
				title: "Insights",
			});
			disabled = new Set(["session-insights"]);
			const off = await row();
			expect(off?.installedPath).toBe(corePackage);
			expect(off?.supersededBy).toBeUndefined();
		} finally {
			setDisabledExtensionsResolver(null);
		}
	});

	it("reads a BOM-prefixed settings file like pi does", () => {
		writeFileSync(settingsPath, `\uFEFF${JSON.stringify({ packages: ["npm:a"] })}`);
		primeUserPiSettings();
		writeFileSync(settingsPath, `\uFEFF${JSON.stringify({ packages: [] })}`);
		expect(handlePiSettingsFileChanged(settingsPath)).toBe(true);
		expect(published).toBe(1);
	});

	it("a switch flipped off and back on during a reload still leaves that loader stale", () => {
		const before = packagePolicyKey();
		bumpPackageSwitchGeneration();
		expect(packagePolicyKey()).not.toBe(before);
	});

	it("treats a repository .pi/settings.json the same way, keyed by worktree", () => {
		const worktree = join(root, "wt");
		mkdirSync(join(worktree, ".pi"), { recursive: true });
		writeFileSync(join(worktree, ".pi", "settings.json"), JSON.stringify({ skills: ["./s"] }));
		expect(handleProjectPiSettingsChanged(worktree)).toBe(true);
		expect(handleProjectPiSettingsChanged(worktree)).toBe(false);
		writeFileSync(join(worktree, ".pi", "settings.json"), JSON.stringify({ skills: [] }));
		expect(handleProjectPiSettingsChanged(worktree)).toBe(true);
	});

	it("a first sight of a worktree without .pi/settings.json, or a primed one, is not a change", () => {
		const bare = join(root, "bare");
		mkdirSync(bare, { recursive: true });
		expect(handleProjectPiSettingsChanged(bare)).toBe(false);
		const primed = join(root, "primed");
		mkdirSync(join(primed, ".pi"), { recursive: true });
		writeFileSync(join(primed, ".pi", "settings.json"), JSON.stringify({ packages: ["npm:x"] }));
		primeProjectPiSettings(primed);
		expect(handleProjectPiSettingsChanged(primed)).toBe(false);
		expect(published).toBe(0);
	});

	it("the agent-dir watcher hands settings.json edits to the packages layer", async () => {
		writeFileSync(settingsPath, JSON.stringify({ packages: [] }));
		primeUserPiSettings();
		const seen: string[] = [];
		const stop = watchUserMcpConfig({ onSettingsChanged: (path) => seen.push(path) });
		try {
			await new Promise((resolve) => setTimeout(resolve, 50));
			writeFileSync(settingsPath, JSON.stringify({ packages: ["npm:a"] }));
			const deadline = Date.now() + 3_000;
			while (seen.length === 0 && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			expect(seen.at(-1)).toBe(settingsPath);
		} finally {
			stop();
		}
	});

	it("isLoaderPolicyStale ignores loaders it never recorded", () => {
		expect(isLoaderPolicyStale({} as never)).toBe(false);
	});
});
