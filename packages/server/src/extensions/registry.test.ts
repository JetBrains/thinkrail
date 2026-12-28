import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	builtinServerExtensions,
	extensionSkillRoots,
	registryInlineExtensions,
	resolveExtensionSkillRoots,
	type ServerExtensionEntry,
	stagedExtensionSkillRoute,
} from "./index";
import { builtinExtensionNames } from "./registry";

describe("server extension registry", () => {
	it("reserves the name of every built-in extension, including those with no server half", () => {
		const root = new URL("../../../../thinkrail-extensions/", import.meta.url);
		const packages = readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name);
		expect(builtinExtensionNames().sort()).toEqual(packages.sort());
	});

	it("lists each extension with its public server specifier bound to the imported descriptor", async () => {
		const specifiers = builtinServerExtensions.map((entry) => entry.specifier);
		expect(specifiers).toEqual([
			"@thinkrail/ext-visualize/server",
			"@thinkrail/ext-ask-user-question/server",
			"@thinkrail/ext-web-access/server",
			"@thinkrail/ext-next-steps/server",
			"@thinkrail/ext-outputs/server",
			"@thinkrail/ext-session-insights/server",
		]);
		expect(new Set(specifiers).size).toBe(specifiers.length);
		for (const entry of builtinServerExtensions) {
			const resolved = createRequire(import.meta.url).resolve(entry.specifier);
			const loaded = (await import(resolved)) as { default: unknown };
			expect(loaded.default).toBe(entry.extension);
		}
		expect(builtinServerExtensions.map((entry) => entry.extension.name)).toEqual([
			"visualize",
			"ask-user-question",
			"web-access",
			"next-steps",
			"outputs",
			"session-insights",
		]);
	});

	it("flattens parent and child factories into named inline extensions", () => {
		const names = (session?: Parameters<typeof registryInlineExtensions>[3]) =>
			registryInlineExtensions("extensions", undefined, builtinServerExtensions, session).map(
				(inline) => (typeof inline === "function" ? "fn" : inline.name),
			);
		expect(names()).toEqual(["web-access", "next-steps"]);
		expect(
			names({
				expectToolResponse: () => {},
				awaitToolResponse: () => Promise.resolve({ kind: "deferred" as const }),
				workspaceFiles: {
					check: async () => {},
					checkArtifacts: async (paths) => paths.map((path) => ({ path })),
					ensureArtifactsDir: async () => {},
					scratchDir: "",
					artifactsDir: "",
				},
			}),
		).toEqual(["visualize", "ask-user-question", "web-access", "next-steps", "outputs"]);
		expect(
			registryInlineExtensions("childExtensions").map((inline) =>
				typeof inline === "function" ? "fn" : inline.name,
			),
		).toEqual(["web-access"]);
	});
});

describe("resolveExtensionSkillRoots", () => {
	function fixture(): { root: string; entry: string } {
		const root = realpathSync(mkdtempSync(join(tmpdir(), "thinkrail-ext-skills-")));
		const extensionDir = join(root, "node_modules", "@acme", "ext-demo");
		const entry = join(extensionDir, "server", "index.ts");
		mkdirSync(join(extensionDir, "server"), { recursive: true });
		writeFileSync(entry, "export default {};\n");
		const skillPackage = join(extensionDir, "node_modules", "@acme", "pi-demo");
		mkdirSync(join(skillPackage, "skills", "demo"), { recursive: true });
		mkdirSync(join(skillPackage, "more-skills"), { recursive: true });
		writeFileSync(
			join(skillPackage, "package.json"),
			JSON.stringify({
				name: "@acme/pi-demo",
				exports: { ".": "./index.ts", "./package.json": "./package.json" },
				pi: { skills: ["./skills", "./more-skills"] },
			}),
		);
		const bare = join(extensionDir, "node_modules", "no-skills");
		mkdirSync(bare, { recursive: true });
		writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "no-skills" }));
		const bad = join(extensionDir, "node_modules", "bad-skills");
		mkdirSync(bad, { recursive: true });
		writeFileSync(join(bad, "package.json"), JSON.stringify({ pi: { skills: "./skills" } }));
		return { root, entry };
	}

	it("resolves pi.skills directories from the extension's own dependency graph", () => {
		const { root, entry } = fixture();
		try {
			const roots = resolveExtensionSkillRoots({
				specifier: entry,
				extension: { name: "demo", extensions: [], skillPackages: ["@acme/pi-demo"] },
			});
			const skillPackage = join(root, "node_modules", "@acme", "ext-demo", "node_modules", "@acme");
			expect(roots).toEqual([
				join(skillPackage, "pi-demo", "skills"),
				join(skillPackage, "pi-demo", "more-skills"),
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("returns nothing for an extension without skill packages and never resolves its entry", () => {
		expect(
			resolveExtensionSkillRoots({
				specifier: "@acme/missing/server",
				extension: { name: "quiet", extensions: [] },
			}),
		).toEqual([]);
	});

	it("fails loudly for a named package that declares no skills", () => {
		const { root, entry } = fixture();
		try {
			for (const name of ["no-skills", "bad-skills"]) {
				expect(() =>
					resolveExtensionSkillRoots({
						specifier: entry,
						extension: { name: "demo", extensions: [], skillPackages: [name] },
					}),
				).toThrow(`${name} declares no pi.skills`);
			}
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("resolves the shipped registry without error", () => {
		for (const entry of builtinServerExtensions) {
			expect(() => resolveExtensionSkillRoots(entry)).not.toThrow();
		}
	});
});

describe("extensionSkillRoots", () => {
	const entry = (name: string, skillPackages?: string[]): ServerExtensionEntry => ({
		specifier: "@acme/never-resolved/server",
		extension: { name, extensions: [], ...(skillPackages ? { skillPackages } : {}) },
	});

	it("maps an extension with skills to its owner folder under a staged skills root", () => {
		const staged = join(tmpdir(), "staged-skills");
		expect(stagedExtensionSkillRoute("web-access")).toBe("extensions/web-access");
		expect(extensionSkillRoots(entry("web-access", ["pi-web-access"]), staged)).toEqual([
			join(staged, "extensions", "web-access"),
		]);
		expect(extensionSkillRoots(entry("visualize"), staged)).toEqual([]);
	});

	it("resolves source roots when nothing is staged", () => {
		for (const shipped of builtinServerExtensions) {
			expect(extensionSkillRoots(shipped)).toEqual(resolveExtensionSkillRoots(shipped));
		}
	});
});
