#!/usr/bin/env bun

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type Argument, parseSync, Visitor } from "oxc-parser";

interface Manifest {
	name?: string;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
}

interface ModuleRule {
	root: string;
	allowed: readonly string[];
	piPackages?: readonly string[];
}

const MODULE_RULES: readonly ModuleRule[] = [
	{
		root: "packages/artifact-tests",
		allowed: ["apps/cli", "packages/server", "packages/shared"],
	},
	{ root: "packages/contracts", allowed: [] },
	{ root: "packages/shared", allowed: ["packages/contracts"] },
	{ root: "packages/pi-delegation", allowed: [] },
	{ root: "packages/pi-background-commands", allowed: [] },
	{ root: "packages/pi-subagents", allowed: ["packages/pi-delegation"] },
	{ root: "packages/pi-dag", allowed: ["packages/pi-delegation"] },
	{
		root: "packages/server",
		allowed: [
			"packages/contracts",
			"packages/locales",
			"packages/shared",
			"packages/spec-graph",
			"packages/pi-delegation",
			"packages/pi-background-commands",
			"packages/pi-subagents",
			"packages/pi-todos",
			"packages/extension-api",
		],
	},
	{
		root: "apps/web",
		allowed: [
			"packages/contracts",
			"packages/locales",
			"packages/ui",
			"packages/extension-api",
			"packages/resource-renderers",
		],
	},
	{ root: "apps/cli", allowed: ["packages/server", "packages/shared"] },
	{
		root: "apps/desktop",
		allowed: ["packages/server", "packages/shared", "packages/contracts", "packages/locales"],
	},
];

const SDK_ROOT = "packages/extension-sdk";
const SDK_SOURCES = [
	"packages/contracts",
	"packages/extension-api",
	"packages/ui",
	"packages/resource-renderers",
];
const EXAMPLES = "extension-examples/";
const INSTALLED_CONTRACT_SOURCES: Readonly<Record<string, RegExp>> = {
	"apps/web": /^src\/extensions\//,
	"packages/server": /^src\/extensions\/installed\//,
};

const DEPENDENCY_SECTIONS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
] as const;
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const EXCLUDED_DIRECTORIES = new Set([
	".git",
	".hutch",
	".cottontail-tmp",
	".stage",
	"artifacts",
	"build",
	"dist",
	"node_modules",
]);

function normalized(path: string): string {
	return path.split(sep).join("/");
}

function workspacePackages(root: string): Map<string, string> {
	const packages = new Map<string, string>();
	for (const base of [
		"apps",
		"extension-examples",
		"packages",
		"pi-extensions",
		"thinkrail-extensions",
	]) {
		const basePath = join(root, base);
		if (!existsSync(basePath)) continue;
		for (const entry of readdirSync(basePath, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const moduleRoot = `${base}/${entry.name}`;
			const manifestPath = join(root, moduleRoot, "package.json");
			if (!existsSync(manifestPath)) continue;
			const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
			if (manifest.name) packages.set(manifest.name, moduleRoot);
		}
	}
	return packages;
}

function moduleRules(absoluteRoot: string, packages: ReadonlyMap<string, string>): ModuleRule[] {
	const roots = [...packages.values()];
	const extensions = roots.filter((root) => root.startsWith("thinkrail-extensions/"));
	const rules = declaredRules(absoluteRoot, packages, roots, extensions);
	const ruled = new Set(rules.map((rule) => rule.root));
	const publicRoots = roots.filter((root) => root !== SDK_ROOT && !root.startsWith(EXAMPLES));
	return [
		...rules,
		...roots.filter((root) => !ruled.has(root)).map((root) => ({ root, allowed: publicRoots })),
	];
}

function declaredRules(
	absoluteRoot: string,
	packages: ReadonlyMap<string, string>,
	roots: readonly string[],
	extensions: readonly string[],
): ModuleRule[] {
	return [
		...MODULE_RULES.map((rule) =>
			rule.root === "apps/web" || rule.root === "packages/server"
				? { ...rule, allowed: [...rule.allowed, ...extensions] }
				: rule,
		),
		...roots
			.filter((root) => root === "packages/ui" || root === "packages/extension-api")
			.map((root) => ({
				root,
				allowed: ["packages/contracts", "packages/locales"],
			})),
		...roots.filter((root) => root === "packages/locales").map((root) => ({ root, allowed: [] })),
		...roots
			.filter((root) => root === "packages/resource-renderers")
			.map((root) => ({
				root,
				allowed: ["packages/contracts", "packages/locales", "packages/ui"],
			})),
		...roots
			.filter((root) => root.startsWith("pi-extensions/"))
			.map((root) => ({ root, allowed: [] })),
		...extensions.map((root) => {
			const piPackages = declaredPiPackages(absoluteRoot, packages, root);
			return {
				root,
				piPackages,
				allowed: [
					"packages/contracts",
					"packages/locales",
					"packages/ui",
					"packages/extension-api",
					"packages/resource-renderers",
					piExtensionRoot(root),
					...piPackages,
				],
			};
		}),
		...roots.filter((root) => root === SDK_ROOT).map((root) => ({ root, allowed: SDK_SOURCES })),
		...roots
			.filter((root) => root.startsWith(EXAMPLES))
			.map((root) => ({ root, allowed: [SDK_ROOT] })),
	];
}

function declaredPiPackages(
	absoluteRoot: string,
	packages: ReadonlyMap<string, string>,
	extensionRoot: string,
): string[] {
	const manifestPath = join(absoluteRoot, extensionRoot, "package.json");
	if (!existsSync(manifestPath)) return [];
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
	return Object.keys(manifest.dependencies ?? {}).flatMap((name) => {
		const root = packages.get(name);
		return root?.startsWith("packages/pi-") ? [root] : [];
	});
}

function piExtensionRoot(extensionRoot: string): string {
	return extensionRoot.replace(/^thinkrail-extensions\//, "pi-extensions/");
}

function sourceFiles(root: string): string[] {
	const files: string[] = [];
	const visit = (path: string): void => {
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			if (entry.isDirectory() && EXCLUDED_DIRECTORIES.has(entry.name)) continue;
			const child = join(path, entry.name);
			if (entry.isDirectory()) visit(child);
			else if (SOURCE_EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf("."))))
				files.push(child);
		}
	};
	visit(root);
	return files;
}

interface SourceImport {
	specifier: string;
	typeOnly: boolean;
}

function stringLiteralValue(node: Argument | null | undefined): string | undefined {
	if (node?.type === "Literal" && typeof node.value === "string") return node.value;
	if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked ?? undefined;
	}
	return undefined;
}

function parseLang(path: string) {
	if (path.endsWith(".tsx")) return "tsx";
	return /\.[mc]?ts$/.test(path) ? "ts" : "jsx";
}

function importSpecifiers(path: string, file: string): SourceImport[] {
	const { program, errors } = parseSync(path, readFileSync(path, "utf8"), {
		lang: parseLang(path),
		...(/\.c[jt]s$/.test(path) ? { sourceType: "commonjs" as const } : {}),
	});
	if (errors.length > 0) {
		throw new Error(`cannot parse ${file}: ${errors.map((error) => error.message).join("; ")}`);
	}
	const specifiers: SourceImport[] = [];
	const add = (node: Argument | null | undefined, typeOnly = false): void => {
		const specifier = stringLiteralValue(node);
		if (specifier !== undefined) specifiers.push({ specifier, typeOnly });
	};
	new Visitor({
		ImportDeclaration(node) {
			add(
				node.source,
				node.importKind === "type" ||
					(node.specifiers.length > 0 &&
						node.specifiers.every(
							(specifier) =>
								specifier.type === "ImportSpecifier" && specifier.importKind === "type",
						)),
			);
		},
		ExportNamedDeclaration(node) {
			add(
				node.source,
				node.exportKind === "type" ||
					(node.specifiers.length > 0 &&
						node.specifiers.every((specifier) => specifier.exportKind === "type")),
			);
		},
		ExportAllDeclaration(node) {
			add(node.source, node.exportKind === "type");
		},
		TSImportEqualsDeclaration(node) {
			if (node.moduleReference.type === "TSExternalModuleReference") {
				add(node.moduleReference.expression, node.importKind === "type");
			}
		},
		ImportExpression(node) {
			add(node.source);
		},
		CallExpression(node) {
			if (node.callee.type === "Identifier" && node.callee.name === "require") {
				add(node.arguments[0]);
			}
		},
		TSImportType(node) {
			add(node.source, true);
		},
	}).visit(program);
	return specifiers;
}

interface WorkspaceTarget {
	root: string;
	name: string;
	subpath: string;
}

function workspaceTarget(
	specifier: string,
	fromFile: string,
	root: string,
	packages: ReadonlyMap<string, string>,
): WorkspaceTarget | undefined {
	if (specifier.startsWith(".")) {
		const target = resolve(dirname(fromFile), specifier);
		for (const [name, moduleRoot] of packages) {
			const modulePath = join(root, moduleRoot);
			if (target === modulePath || target.startsWith(`${modulePath}${sep}`)) {
				return { root: moduleRoot, name, subpath: normalized(relative(modulePath, target)) };
			}
		}
		return undefined;
	}
	for (const [name, moduleRoot] of packages) {
		if (specifier === name || specifier.startsWith(`${name}/`)) {
			const modulePath = join(root, moduleRoot);
			const target = resolve(modulePath, specifier.slice(name.length + 1));
			return { root: moduleRoot, name, subpath: normalized(relative(modulePath, target)) };
		}
	}
	return undefined;
}

function allowedEdge(rule: ModuleRule, target: string): boolean {
	return target === rule.root || rule.allowed.includes(target);
}

function sourceHalf(subpath: string): "web" | "server" | undefined {
	const match = /^(web|server)(?:\/|$|\.[cm]?[jt]sx?$)/.exec(subpath);
	return match?.[1] as "web" | "server" | undefined;
}

function sourceRule(rule: ModuleRule, subpath: string): ModuleRule {
	if (rule.root === SDK_ROOT) {
		return /^(?:src\/types|tools)\//.test(subpath) ? rule : { ...rule, allowed: [] };
	}
	if (!rule.root.startsWith("thinkrail-extensions/")) return rule;
	switch (sourceHalf(subpath)) {
		case "web":
			return {
				...rule,
				allowed: [
					"packages/contracts",
					"packages/locales",
					"packages/ui",
					"packages/extension-api",
					"packages/resource-renderers",
					piExtensionRoot(rule.root),
				],
			};
		case "server":
			return {
				...rule,
				allowed: ["packages/extension-api", piExtensionRoot(rule.root), ...(rule.piPackages ?? [])],
			};
		default:
			return rule;
	}
}

function sdkEntries(half: "web" | "server" | undefined, exports: readonly string[]): string[] {
	const entries = exports.filter((key) => !/\.(?:json|css)$/.test(key));
	if (half === "server") return entries.filter((key) => key === "./server");
	if (half === "web") return entries.filter((key) => key !== "./server");
	return entries;
}

function sourceViolation(
	rule: ModuleRule,
	subpath: string,
	{ specifier, typeOnly }: SourceImport,
	target: WorkspaceTarget | undefined,
	sdkExports: readonly string[],
): string | undefined {
	if (target && !allowedEdge(sourceRule(rule, subpath), target.root)) {
		return `creates forbidden ${rule.root} -> ${target.root} edge`;
	}
	const example = rule.root.startsWith(EXAMPLES);
	const extension = rule.root.startsWith("thinkrail-extensions/") || example;
	const half = sourceHalf(subpath);
	const sdk = rule.root === "packages/extension-api";
	const sdkHalf = sourceHalf(subpath.replace(/^src\//, ""));
	if (target) {
		if (extension && target.root === rule.root && half) {
			const targetHalf = sourceHalf(target.subpath);
			if (targetHalf && targetHalf !== half) return "crosses extension web/server source halves";
		}
		if (
			sdk &&
			sdkHalf !== "server" &&
			target.root === rule.root &&
			sourceHalf(target.subpath.replace(/^src\//, "")) === "server"
		) {
			return "leaks extension-api's server half into browser sources";
		}
		if (example && target.root === SDK_ROOT) {
			const entries = sdkEntries(half, sdkExports);
			if (!entries.some((entry) => specifier === `${target.name}${entry.slice(1)}`)) {
				return `may use only ${entries.map((entry) => `${target.name}${entry.slice(1)}`).join(", ")}`;
			}
		}
		let publicEntry: "web" | "server" | undefined;
		if (target.root.startsWith("thinkrail-extensions/")) {
			if (rule.root === "apps/web") publicEntry = "web";
			if (rule.root === "packages/server") publicEntry = "server";
		} else if (target.root === "packages/extension-api" && !sdk) {
			if (rule.root === "apps/web" || (extension && half === "web")) publicEntry = "web";
			if (rule.root === "packages/server" || (extension && half === "server"))
				publicEntry = "server";
		}
		if (publicEntry) {
			const entries = [`${target.name}/${publicEntry}`];
			if (
				target.root === "packages/extension-api" &&
				INSTALLED_CONTRACT_SOURCES[rule.root]?.test(subpath)
			) {
				entries.push(`${target.name}/installed`);
			}
			if (!entries.includes(specifier)) return `may use only public ${entries.join(", ")}`;
		}
	}
	const browserSafe =
		rule.root === "apps/web" ||
		rule.root === "packages/ui" ||
		rule.root === "packages/resource-renderers" ||
		rule.root === "packages/contracts" ||
		rule.root === "packages/locales" ||
		sdk ||
		rule.root === SDK_ROOT ||
		(extension && half === "web");
	const piPackage =
		target?.root.startsWith("pi-extensions/") ||
		/^(?:@[^/]+\/)?pi-[^/]+(?:\/|$)/.test(target?.name ?? specifier);
	if (browserSafe && !typeOnly && piPackage)
		return "creates forbidden pi value import in browser-safe sources";
	return undefined;
}

export function moduleBoundaryViolations(root: string): string[] {
	const absoluteRoot = resolve(root);
	const packages = workspacePackages(absoluteRoot);
	const violations: string[] = [];
	const sdkManifest = join(absoluteRoot, SDK_ROOT, "package.json");
	const sdkExports = existsSync(sdkManifest)
		? Object.keys(
				(JSON.parse(readFileSync(sdkManifest, "utf8")) as { exports?: Record<string, unknown> })
					.exports ?? {},
			)
		: [];
	for (const rule of moduleRules(absoluteRoot, packages)) {
		const modulePath = join(absoluteRoot, rule.root);
		const manifestPath = join(modulePath, "package.json");
		if (!existsSync(manifestPath)) {
			violations.push(`${rule.root}/package.json is missing`);
			continue;
		}
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
		for (const section of DEPENDENCY_SECTIONS) {
			for (const dependency of Object.keys(manifest[section] ?? {})) {
				const target = packages.get(dependency);
				if (target && !allowedEdge(rule, target)) {
					violations.push(
						`${rule.root}/package.json: ${section}.${dependency} creates forbidden ${rule.root} -> ${target} edge`,
					);
				}
			}
		}
		for (const path of sourceFiles(modulePath)) {
			const file = normalized(relative(absoluteRoot, path));
			for (const sourceImport of importSpecifiers(path, file)) {
				const target = workspaceTarget(sourceImport.specifier, path, absoluteRoot, packages);
				const violation = sourceViolation(
					rule,
					normalized(relative(modulePath, path)),
					sourceImport,
					target,
					sdkExports,
				);
				if (violation) {
					violations.push(`${file}: import ${JSON.stringify(sourceImport.specifier)} ${violation}`);
				}
			}
		}
	}
	return violations.sort();
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const violations = moduleBoundaryViolations(root);
	if (violations.length > 0) {
		console.error("Module boundary violations:");
		for (const violation of violations) console.error(`  - ${violation}`);
		process.exit(1);
	}
	console.log(
		`check-module-boundaries: OK (${moduleRules(resolve(root), workspacePackages(resolve(root))).length} module boundaries enforced)`,
	);
}
