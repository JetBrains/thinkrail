import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moduleBoundaryViolations } from "./check-module-boundaries";

const roots: string[] = [];

const modules = {
	"packages/artifact-tests": "@thinkrail/artifact-tests",
	"packages/channel": "@thinkrail/channel",
	"packages/contracts": "@thinkrail/contracts",
	"packages/shared": "@thinkrail/shared",
	"packages/pi-delegation": "pi-delegation",
	"packages/pi-background-commands": "pi-background-commands",
	"packages/pi-subagents": "pi-subagents",
	"packages/pi-dag": "pi-dag",
	"pi-extensions/visualize": "@thinkrail/pi-visualize",
	"packages/server": "@thinkrail/server",
	"apps/web": "@thinkrail/web",
	"apps/cli": "@thinkrail/cli",
	"apps/desktop": "@thinkrail/desktop",
} as const;

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, content: string): void {
	const target = join(root, path);
	mkdirSync(join(target, ".."), { recursive: true });
	writeFileSync(target, content);
}

function fixture(): string {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-module-boundaries-"));
	roots.push(root);
	const dependencies: Record<string, Record<string, string>> = {
		"packages/artifact-tests": {
			"@thinkrail/cli": "workspace:*",
			"@thinkrail/server": "workspace:*",
			"@thinkrail/shared": "workspace:*",
		},
		"packages/shared": { "@thinkrail/contracts": "workspace:*" },
		"packages/pi-subagents": { "pi-delegation": "workspace:*" },
		"packages/pi-dag": { "pi-delegation": "workspace:*" },
		"packages/server": {
			"@thinkrail/contracts": "workspace:*",
			"@thinkrail/shared": "workspace:*",
			"pi-delegation": "workspace:*",
			"pi-background-commands": "workspace:*",
			"pi-subagents": "workspace:*",
		},
		"apps/web": { "@thinkrail/contracts": "workspace:*" },
		"apps/cli": {
			"@thinkrail/server": "workspace:*",
			"@thinkrail/shared": "workspace:*",
		},
		"apps/desktop": {
			"@thinkrail/server": "workspace:*",
			"@thinkrail/shared": "workspace:*",
		},
	};
	for (const [moduleRoot, name] of Object.entries(modules)) {
		write(
			root,
			`${moduleRoot}/package.json`,
			JSON.stringify({ name, dependencies: dependencies[moduleRoot] ?? {} }),
		);
	}
	return root;
}

test("accepts the declared package rings and thin launcher edges", () => {
	const root = fixture();
	write(
		root,
		"packages/shared/src/value.ts",
		'import type { Project } from "@thinkrail/contracts";',
	);
	write(root, "packages/pi-subagents/src/value.ts", 'export * from "pi-delegation";');
	write(
		root,
		"packages/server/src/value.ts",
		'import "pi-delegation"; import "pi-subagents"; import "pi-background-commands"; export * from "@thinkrail/contracts";',
	);
	write(root, "apps/web/src/value.tsx", 'import type { Project } from "@thinkrail/contracts";');
	write(root, "apps/cli/src/value.ts", 'import { bootHost } from "@thinkrail/server";');
	write(
		root,
		"packages/artifact-tests/src/value.ts",
		'import "@thinkrail/server/history-test-fixtures"; import "@thinkrail/cli/artifact";',
	);
	write(
		root,
		"apps/desktop/src/value.ts",
		'const host = import("@thinkrail/server/build-support");',
	);

	expect(moduleBoundaryViolations(root)).toEqual([]);
});

test("keeps DAG orchestration portable and out of delegation and the unbundled host", () => {
	const root = fixture();
	write(root, "packages/pi-dag/index.ts", 'export * from "pi-delegation";');
	expect(moduleBoundaryViolations(root)).toEqual([]);
	write(root, "packages/pi-dag/leak.ts", 'import "@thinkrail/server"; import "pi-subagents";');
	write(root, "packages/pi-delegation/leak.ts", 'import "pi-dag";');
	write(root, "packages/server/dag.ts", 'import "pi-dag";');
	expect(moduleBoundaryViolations(root)).toEqual([
		'packages/pi-dag/leak.ts: import "@thinkrail/server" creates forbidden packages/pi-dag -> packages/server edge',
		'packages/pi-dag/leak.ts: import "pi-subagents" creates forbidden packages/pi-dag -> packages/pi-subagents edge',
		'packages/pi-delegation/leak.ts: import "pi-dag" creates forbidden packages/pi-delegation -> packages/pi-dag edge',
		'packages/server/dag.ts: import "pi-dag" creates forbidden packages/server -> packages/pi-dag edge',
	]);
});

test("keeps background commands portable and out of browser imports", () => {
	const root = fixture();
	write(root, "packages/pi-background-commands/src/leak.ts", 'import "@thinkrail/server";');
	write(root, "packages/pi-background-commands/src/delegation.ts", 'import "pi-delegation";');
	write(
		root,
		"apps/web/src/commandLeak.ts",
		'import type { Command } from "pi-background-commands";',
	);
	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/web/src/commandLeak.ts: import "pi-background-commands" creates forbidden apps/web -> packages/pi-background-commands edge',
		'packages/pi-background-commands/src/delegation.ts: import "pi-delegation" creates forbidden packages/pi-background-commands -> packages/pi-delegation edge',
		'packages/pi-background-commands/src/leak.ts: import "@thinkrail/server" creates forbidden packages/pi-background-commands -> packages/server edge',
	]);
});

test("keeps published pi packages free of host imports and unwired from the host until their wiring PR", () => {
	const root = fixture();
	write(root, "pi-extensions/visualize/index.ts", 'import { Type } from "typebox";');
	expect(moduleBoundaryViolations(root)).toEqual([]);
	write(
		root,
		"pi-extensions/visualize/src/leak.ts",
		'import "@thinkrail/server"; import "pi-delegation";',
	);
	write(root, "packages/server/src/early.ts", 'import "@thinkrail/pi-visualize";');
	write(
		root,
		"apps/web/src/early.ts",
		'import type { VisualizeParams } from "@thinkrail/pi-visualize";',
	);
	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/web/src/early.ts: import "@thinkrail/pi-visualize" creates forbidden apps/web -> pi-extensions/visualize edge',
		'packages/server/src/early.ts: import "@thinkrail/pi-visualize" creates forbidden packages/server -> pi-extensions/visualize edge',
		'pi-extensions/visualize/src/leak.ts: import "@thinkrail/server" creates forbidden pi-extensions/visualize -> packages/server edge',
		'pi-extensions/visualize/src/leak.ts: import "pi-delegation" creates forbidden pi-extensions/visualize -> packages/pi-delegation edge',
	]);
});

test("keeps artifact test infrastructure out of product code", () => {
	const root = fixture();
	write(root, "apps/desktop/src/testLeak.ts", 'import "@thinkrail/artifact-tests";');
	write(root, "packages/server/src/testLeak.ts", 'import "@thinkrail/artifact-tests";');
	write(root, "packages/artifact-tests/src/webLeak.ts", 'import "@thinkrail/web";');
	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/desktop/src/testLeak.ts: import "@thinkrail/artifact-tests" creates forbidden apps/desktop -> packages/artifact-tests edge',
		'packages/artifact-tests/src/webLeak.ts: import "@thinkrail/web" creates forbidden packages/artifact-tests -> apps/web edge',
		'packages/server/src/testLeak.ts: import "@thinkrail/artifact-tests" creates forbidden packages/server -> packages/artifact-tests edge',
	]);
});

test("keeps the end-to-end channel workspace-free but for its link client, and reachable only from installed clients and the host", () => {
	const root = fixture();
	write(root, "packages/channel/src/index.ts", 'import "@noble/curves/ed25519.js";');
	write(
		root,
		"packages/server/src/channel.ts",
		'import { acceptChannel } from "@thinkrail/channel";',
	);
	write(root, "apps/cli/src/attach.ts", 'import { connectChannel } from "@thinkrail/channel";');
	write(root, "apps/desktop/src/hosts.ts", 'import { connectChannel } from "@thinkrail/channel";');
	write(root, "packages/channel/src/link/pair.ts", 'import "@thinkrail/contracts";');
	expect(moduleBoundaryViolations(root)).toEqual([]);

	write(root, "packages/channel/src/leak.ts", 'import "@thinkrail/contracts";');
	write(
		root,
		"apps/web/src/channel.ts",
		'import type { SecureChannel } from "@thinkrail/channel";',
	);
	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/web/src/channel.ts: import "@thinkrail/channel" creates forbidden apps/web -> packages/channel edge',
		'packages/channel/src/leak.ts: import "@thinkrail/contracts" creates forbidden packages/channel -> packages/contracts edge',
	]);
});

test("ignores generated framework files without excluding desktop source", () => {
	const root = fixture();
	write(root, "apps/desktop/.hutch/devkit/api/example.ts", 'import "@thinkrail/web";');
	write(root, "apps/desktop/.cottontail-tmp/loader.mjs", 'import "@thinkrail/web";');
	write(root, "apps/desktop/src/example.ts", 'import "@thinkrail/web";');

	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/desktop/src/example.ts: import "@thinkrail/web" creates forbidden apps/desktop -> apps/web edge',
	]);
});

test("rejects manifest, type-only, dynamic, CommonJS, and relative cross-boundary edges", () => {
	const root = fixture();
	write(
		root,
		"apps/desktop/package.json",
		JSON.stringify({
			name: "@thinkrail/desktop",
			dependencies: {
				"@thinkrail/server": "workspace:*",
				"@thinkrail/shared": "workspace:*",
				"@thinkrail/web": "workspace:*",
			},
		}),
	);
	write(
		root,
		"apps/web/src/typeLeak.ts",
		'import type { RunningServer } from "@thinkrail/server";',
	);
	write(root, "apps/web/src/commonJsLeak.cjs", 'require("@thinkrail/server");');
	write(root, "apps/cli/src/dynamicLeak.ts", 'void import("@thinkrail/web");');
	write(root, "packages/shared/src/relativeLeak.ts", 'export * from "../../server/src/index";');
	write(root, "packages/pi-delegation/src/leak.ts", 'import "pi-subagents";');

	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/cli/src/dynamicLeak.ts: import "@thinkrail/web" creates forbidden apps/cli -> apps/web edge',
		"apps/desktop/package.json: dependencies.@thinkrail/web creates forbidden apps/desktop -> apps/web edge",
		'apps/web/src/commonJsLeak.cjs: import "@thinkrail/server" creates forbidden apps/web -> packages/server edge',
		'apps/web/src/typeLeak.ts: import "@thinkrail/server" creates forbidden apps/web -> packages/server edge',
		'packages/pi-delegation/src/leak.ts: import "pi-subagents" creates forbidden packages/pi-delegation -> packages/pi-subagents edge',
		'packages/shared/src/relativeLeak.ts: import "../../server/src/index" creates forbidden packages/shared -> packages/server edge',
	]);
});

test("scans JSX in plain JavaScript sources", () => {
	const root = fixture();
	write(
		root,
		"apps/web/src/component.js",
		'const server = require("@thinkrail/server");\nexport const view = <div />;',
	);

	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/web/src/component.js: import "@thinkrail/server" creates forbidden apps/web -> packages/server edge',
	]);
});

test("parses .cjs sources as CommonJS", () => {
	const root = fixture();
	write(
		root,
		"apps/web/src/config.cjs",
		'const server = require("@thinkrail/server");\nif (!server) return;\nmodule.exports = server;',
	);

	expect(moduleBoundaryViolations(root)).toEqual([
		'apps/web/src/config.cjs: import "@thinkrail/server" creates forbidden apps/web -> packages/server edge',
	]);
});

test("fails on a source file it cannot parse", () => {
	const root = fixture();
	write(
		root,
		"apps/web/src/broken.ts",
		'import { x } from "@thinkrail/server";\nexport const y = x +;',
	);

	expect(() => moduleBoundaryViolations(root)).toThrow(/cannot parse apps\/web\/src\/broken\.ts: /);
});

function sdkFixture(): string {
	const root = fixture();
	for (const [moduleRoot, name] of Object.entries({
		"packages/ui": "@thinkrail/ui",
		"packages/extension-api": "@thinkrail/extension-api",
		"pi-extensions/future": "@thinkrail/pi-future",
		"thinkrail-extensions/future": "@thinkrail/ext-future",
		"thinkrail-extensions/another": "@thinkrail/ext-another",
	})) {
		write(root, `${moduleRoot}/package.json`, JSON.stringify({ name }));
	}
	return root;
}

const importForms = [
	["side effect", (s: string) => `import "${s}";`],
	["type import", (s: string) => `import type { Value } from "${s}";`],
	["inline type", (s: string) => `import { type Value } from "${s}";`],
	["re-export", (s: string) => `export * from "${s}";`],
	["type re-export", (s: string) => `export type { Value } from "${s}";`],
	["inline type re-export", (s: string) => `export { type Value } from "${s}";`],
	["dynamic import", (s: string) => `void import("${s}");`],
	["template import", (s: string) => `void import(\`${s}\`);`],
	["require", (s: string) => `require("${s}");`],
	["import equals", (s: string) => `import value = require("${s}");`],
	["import type expression", (s: string) => `type Value = import("${s}").Value;`],
] as const;

test.each(importForms)("rejects extension half crossings via %s", (_label, source) => {
	const root = sdkFixture();
	for (const [from, to] of [
		["web", "server"],
		["server", "web"],
	] as const) {
		for (const [kind, specifier] of [
			["relative", `../../${to}/index`],
			["public", `@thinkrail/ext-future/${to}`],
			["deep", `@thinkrail/ext-future/${to}/internal`],
			["traversal", `@thinkrail/ext-future/${from}/../${to}/index`],
		] as const) {
			write(root, `thinkrail-extensions/future/${from}/nested/${kind}.ts`, source(specifier));
		}
	}
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(8);
	for (const violation of violations) expect(violation).toContain("source halves");
});

const hostEntryLeaks = [
	"",
	"/web",
	"/server",
	"/web/internal",
	"/server/internal",
	"/web/../server",
	"/web/index.ts",
	"/server/index.ts",
];

for (const [host, entry, relativeBase] of [
	["apps/web", "web", "../../../thinkrail-extensions"],
	["packages/server", "server", "../../../thinkrail-extensions"],
] as const) {
	test.each(hostEntryLeaks.filter((suffix) => suffix !== `/${entry}`))(
		`${host} rejects extension entry %s`,
		(suffix) => {
			const root = sdkFixture();
			const specifier = `@thinkrail/ext-future${suffix}`;
			write(root, `${host}/src/leak.ts`, `export type { Value } from "${specifier}";`);
			const violations = moduleBoundaryViolations(root);
			expect(violations).toHaveLength(1);
			expect(violations[0]).toContain(`only public @thinkrail/ext-future/${entry}`);
		},
	);
	test(`${host} rejects relative imports even into the correct extension half`, () => {
		const root = sdkFixture();
		write(root, `${host}/src/leak.ts`, `require("${relativeBase}/future/${entry}/index");`);
		const violations = moduleBoundaryViolations(root);
		expect(violations).toHaveLength(1);
		expect(violations[0]).toContain(`only public @thinkrail/ext-future/${entry}`);
	});
}

test("discovers new pi and ThinkRail extensions and rejects host and sibling dependencies", () => {
	const root = sdkFixture();
	write(root, "pi-extensions/future/leak.ts", 'import "@thinkrail/server";');
	write(root, "thinkrail-extensions/another/web/leak.ts", 'import "@thinkrail/web";');
	write(root, "thinkrail-extensions/future/server/leak.ts", 'import "@thinkrail/server";');
	write(
		root,
		"thinkrail-extensions/future/web/pi.ts",
		'import type { Value } from "@thinkrail/pi-future"; import { value } from "@thinkrail/pi-future";',
	);
	write(root, "thinkrail-extensions/future/server/sibling.ts", 'import "@thinkrail/pi-visualize";');
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(5);
	expect(violations.filter((violation) => violation.includes("web/pi.ts"))).toEqual([
		expect.stringContaining("pi value import"),
	]);
});

test.each(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"])(
	"checks discovered SDK and extension manifest %s edges",
	(section) => {
		const root = sdkFixture();
		for (const [moduleRoot, name] of Object.entries({
			"packages/ui": "@thinkrail/ui",
			"packages/extension-api": "@thinkrail/extension-api",
			"pi-extensions/future": "@thinkrail/pi-future",
			"thinkrail-extensions/future": "@thinkrail/ext-future",
		})) {
			write(
				root,
				`${moduleRoot}/package.json`,
				JSON.stringify({
					name,
					[section]: { "@thinkrail/web": "workspace:*" },
				}),
			);
		}
		expect(moduleBoundaryViolations(root)).toHaveLength(4);
	},
);

test("SDK sources cannot reach host internals or each other", () => {
	const root = sdkFixture();
	write(
		root,
		"packages/ui/src/leak.ts",
		'import "@thinkrail/web"; import "@thinkrail/extension-api/server";',
	);
	write(
		root,
		"packages/extension-api/src/leak.ts",
		'export * from "@thinkrail/ui"; import "@thinkrail/server";',
	);
	expect(moduleBoundaryViolations(root)).toHaveLength(4);
});

for (const [file, relativeSpecifier] of [
	["apps/web/src/leak.ts", "../../../packages/extension-api/src/web"],
	["thinkrail-extensions/future/web/leak.ts", "../../../packages/extension-api/src/web"],
] as const) {
	test.each(["", "/server", "/web/helpers", "/web/../server"])(
		`${file} rejects extension-api entry %s`,
		(suffix) => {
			const root = sdkFixture();
			write(root, file, `export * from "@thinkrail/extension-api${suffix}";`);
			const violations = moduleBoundaryViolations(root);
			expect(violations).toHaveLength(1);
			expect(violations[0]).toContain(
				file.startsWith("apps/") ? "only public @thinkrail/extension-api/web" : "creates forbidden",
			);
		},
	);
	test(`${file} rejects extension-api relative bypass`, () => {
		const root = sdkFixture();
		write(root, file, `import type { Value } from "${relativeSpecifier}";`);
		expect(moduleBoundaryViolations(root)).toHaveLength(1);
	});
}

test.each([
	["apps/web/src/chat/leak.ts", "only public @thinkrail/extension-api/web"],
	["packages/server/src/agent/leak.ts", "only public @thinkrail/extension-api/server"],
	["packages/server/src/extensions/leak.ts", "only public @thinkrail/extension-api/server"],
	["thinkrail-extensions/future/web/leak.ts", "creates forbidden"],
	["thinkrail-extensions/future/server/leak.ts", "creates forbidden"],
])("%s cannot import the installed-extension contract", (file, message) => {
	const root = sdkFixture();
	write(root, file, 'import { EXTENSION_API_VERSION } from "@thinkrail/extension-api/installed";');
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(1);
	expect(violations[0]).toContain(message);
});

test("only the extension runtimes import the installed-extension contract", () => {
	const root = sdkFixture();
	const source = 'import { EXTENSION_API_VERSION } from "@thinkrail/extension-api/installed";';
	write(root, "apps/web/src/extensions/host.ts", source);
	write(root, "packages/server/src/extensions/installed/runtime.ts", source);
	expect(moduleBoundaryViolations(root)).toEqual([]);
	write(root, "apps/web/src/extensions/host.ts", 'import "@thinkrail/extension-api/server";');
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(1);
	expect(violations[0]).toContain(
		"only public @thinkrail/extension-api/web, @thinkrail/extension-api/installed",
	);
});

test.each([
	["src/web.ts", "./server"],
	["src/web/helpers.ts", "../server/index"],
	["web/index.ts", "../server/index"],
	["src/helpers.ts", "@thinkrail/extension-api/server"],
])("extension-api %s cannot leak its server half", (file, specifier) => {
	const root = sdkFixture();
	write(root, `packages/extension-api/${file}`, `export type { Value } from "${specifier}";`);
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(1);
	expect(violations[0]).toContain("server half");
});

const runtimePiImports = [
	'import { value } from "@earendil-works/pi-ai";',
	'import { type Value, value } from "@earendil-works/pi-ai";',
	'import value, { type Value } from "@earendil-works/pi-ai";',
	'export { type Value, value } from "@earendil-works/pi-ai";',
	'export * from "@earendil-works/pi-coding-agent";',
	'export * as pi from "@earendil-works/pi-ai";',
	'import "@earendil-works/pi-agent-core";',
	'void import("@earendil-works/pi-ai");',
	'require("@earendil-works/pi-coding-agent");',
	'import pi = require("@earendil-works/pi-ai");',
	'import "@mariozechner/pi-ai";',
	'import "pi-web-access";',
];

test.each([
	"apps/web/src/leak.ts",
	"packages/ui/src/leak.ts",
	"packages/contracts/src/leak.ts",
	"packages/extension-api/src/web.ts",
	"packages/extension-api/src/server.ts",
	"thinkrail-extensions/future/web/leak.ts",
])("%s rejects pi runtime imports but accepts explicit external pi types", (file) => {
	const root = sdkFixture();
	write(root, file, runtimePiImports.join("\n"));
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(runtimePiImports.length);
	for (const violation of violations) expect(violation).toContain("pi value import");
	write(
		root,
		file,
		[
			'import type { Value } from "@earendil-works/pi-ai";',
			'import { type Value } from "@earendil-works/pi-ai";',
			'export type { Value } from "@earendil-works/pi-ai";',
			'export { type Value } from "@earendil-works/pi-ai";',
			'export type * from "@earendil-works/pi-ai";',
			'import type Value = require("@earendil-works/pi-ai");',
			'type Value = import("@earendil-works/pi-ai").Value;',
			'type Value = typeof import("@earendil-works/pi-ai");',
		].join("\n"),
	);
	expect(moduleBoundaryViolations(root)).toEqual([]);
});

test("accepts SDK edges, extension manifest unions, same-half sources, and public host entries", () => {
	const root = sdkFixture();
	for (const [moduleRoot, name, dependencies] of [
		["packages/ui", "@thinkrail/ui", ["@thinkrail/contracts"]],
		["packages/extension-api", "@thinkrail/extension-api", ["@thinkrail/contracts"]],
		[
			"thinkrail-extensions/future",
			"@thinkrail/ext-future",
			["@thinkrail/extension-sdk", "@thinkrail/pi-future"],
		],
		[
			"apps/web",
			"@thinkrail/web",
			[
				"@thinkrail/ui",
				"@thinkrail/extension-api",
				"@thinkrail/contracts",
				"@thinkrail/ext-future",
			],
		],
		["packages/server", "@thinkrail/server", ["@thinkrail/extension-api", "@thinkrail/ext-future"]],
	] as const) {
		write(
			root,
			`${moduleRoot}/package.json`,
			JSON.stringify({
				name,
				dependencies: Object.fromEntries(dependencies.map((name) => [name, "workspace:*"])),
			}),
		);
	}
	write(root, "packages/ui/src/index.ts", 'export type { Value } from "@thinkrail/contracts";');
	write(
		root,
		"packages/extension-api/src/web.ts",
		'import "@thinkrail/contracts"; import "./helpers";',
	);
	write(
		root,
		"packages/extension-api/src/server.ts",
		'import type { Value } from "@earendil-works/pi-coding-agent";',
	);
	write(
		root,
		"thinkrail-extensions/future/web/index.ts",
		'import "@thinkrail/extension-sdk/web"; import "./component";',
	);
	write(
		root,
		"thinkrail-extensions/future/web/component.tsx",
		'export * from "@thinkrail/ext-future/web/helpers";',
	);
	write(
		root,
		"thinkrail-extensions/future/server/index.ts",
		'import type { ServerExtension } from "@thinkrail/extension-sdk/server"; import "@thinkrail/pi-future"; import "@earendil-works/pi-coding-agent"; import "./helpers";',
	);
	write(
		root,
		"apps/web/src/registry.ts",
		'import "@thinkrail/ext-future/web"; import "@thinkrail/ext-another/web"; import "@thinkrail/ui"; import "@thinkrail/ui/dialog"; import "@thinkrail/extension-api/web";',
	);
	write(
		root,
		"packages/server/src/registry.ts",
		'import "@thinkrail/ext-future/server"; import "@thinkrail/ext-another/server"; import "@thinkrail/extension-api/server";',
	);
	expect(moduleBoundaryViolations(root)).toEqual([]);
});

test("keeps resource renderers on contracts and ui, consumed by the web app only", () => {
	const root = fixture();
	write(
		root,
		"packages/ui/package.json",
		JSON.stringify({
			name: "@thinkrail/ui",
			dependencies: { "@thinkrail/contracts": "workspace:*" },
		}),
	);
	write(
		root,
		"packages/resource-renderers/package.json",
		JSON.stringify({
			name: "@thinkrail/resource-renderers",
			dependencies: { "@thinkrail/contracts": "workspace:*", "@thinkrail/ui": "workspace:*" },
		}),
	);
	write(
		root,
		"packages/resource-renderers/src/view.tsx",
		'import type { ReviewAnchor } from "@thinkrail/contracts"; import "@thinkrail/ui/button";',
	);
	write(root, "apps/web/src/pane.tsx", 'import "@thinkrail/resource-renderers";');
	expect(moduleBoundaryViolations(root)).toEqual([]);

	write(root, "packages/resource-renderers/src/leak.ts", 'import "@thinkrail/server";');
	expect(moduleBoundaryViolations(root)).toEqual([
		'packages/resource-renderers/src/leak.ts: import "@thinkrail/server" creates forbidden packages/resource-renderers -> packages/server edge',
	]);
});

test("locales is a leaf every UI surface and the host may import", () => {
	const root = fixture();
	for (const [moduleRoot, name, dependencies] of [
		["packages/locales", "@thinkrail/locales", []],
		["packages/ui", "@thinkrail/ui", ["@thinkrail/locales"]],
		["apps/web", "@thinkrail/web", ["@thinkrail/contracts", "@thinkrail/locales"]],
	] as const) {
		write(
			root,
			`${moduleRoot}/package.json`,
			JSON.stringify({
				name,
				dependencies: Object.fromEntries(dependencies.map((dep) => [dep, "workspace:*"])),
			}),
		);
	}
	write(root, "apps/web/src/a.ts", 'import "@thinkrail/locales/react";');
	write(root, "packages/ui/a.ts", 'import "@thinkrail/locales/react";');
	write(root, "packages/server/src/a.ts", 'import "@thinkrail/locales";');
	write(root, "apps/desktop/src/a.ts", 'import "@thinkrail/locales";');
	expect(moduleBoundaryViolations(root)).toEqual([]);

	write(root, "packages/locales/src/b.ts", 'import "@thinkrail/contracts";');
	expect(moduleBoundaryViolations(root)).toEqual([
		'packages/locales/src/b.ts: import "@thinkrail/contracts" creates forbidden packages/locales -> packages/contracts edge',
	]);
});

function publishedSdkFixture(): string {
	const root = sdkFixture();
	for (const [moduleRoot, name, dependencies] of [
		["packages/resource-renderers", "@thinkrail/resource-renderers", ["@thinkrail/ui"]],
		[
			"packages/extension-sdk",
			"@thinkrail/extension-sdk",
			["@thinkrail/extension-api", "@thinkrail/ui", "@thinkrail/resource-renderers"],
		],
		[
			"extension-examples/sample",
			"@thinkrail/example-extension-sample",
			["@thinkrail/extension-sdk"],
		],
		["apps/website", "@thinkrail/website", []],
	] as const) {
		write(
			root,
			`${moduleRoot}/package.json`,
			JSON.stringify({
				name,
				...(moduleRoot === "packages/extension-sdk"
					? {
							exports: Object.fromEntries(
								[
									"./server",
									"./web",
									"./resources",
									"./ui/button",
									"./shared-modules.json",
									"./theme.css",
								].map((key) => [key, `./dist/${key}.js`]),
							),
						}
					: {}),
				devDependencies: Object.fromEntries(dependencies.map((dep) => [dep, "workspace:*"])),
			}),
		);
	}
	write(
		root,
		"packages/extension-sdk/src/types/ui/button.ts",
		'export * from "@thinkrail/ui/button";',
	);
	write(
		root,
		"packages/extension-sdk/src/types/resources.ts",
		'export type { ResourceScope } from "@thinkrail/resource-renderers";',
	);
	write(
		root,
		"packages/extension-sdk/tools/sources.ts",
		'import "@thinkrail/extension-api/web"; import "@thinkrail/ui/utils";',
	);
	write(
		root,
		"packages/extension-sdk/src/server.ts",
		'import type { ExtensionFactory } from "@earendil-works/pi-coding-agent"; import "./shared";',
	);
	write(
		root,
		"extension-examples/sample/web/index.tsx",
		'import "@thinkrail/extension-sdk/web"; import "@thinkrail/extension-sdk/ui/button"; import "@thinkrail/extension-sdk/resources"; import "react"; import "./card";',
	);
	write(
		root,
		"extension-examples/sample/server/index.ts",
		'import "@thinkrail/extension-sdk/server"; import { Type } from "typebox"; import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"; import "./math";',
	);
	write(
		root,
		"extension-examples/sample/test/build.test.ts",
		'import "@thinkrail/extension-sdk/server"; import "@thinkrail/extension-sdk/web";',
	);
	return root;
}

test("a built-in uses only public SDK entries from its own half", () => {
	const root = publishedSdkFixture();
	const dir = "thinkrail-extensions/next-steps";
	write(
		root,
		`${dir}/package.json`,
		JSON.stringify({
			name: "@thinkrail/ext-next-steps",
			devDependencies: { "@thinkrail/extension-sdk": "workspace:*" },
		}),
	);
	write(
		root,
		`${dir}/web/index.ts`,
		'import type { WebExtension } from "@thinkrail/extension-sdk/web";',
	);
	write(
		root,
		`${dir}/server/index.ts`,
		'import type { ServerExtension } from "@thinkrail/extension-sdk/server";',
	);
	expect(moduleBoundaryViolations(root)).toEqual([]);
	for (const [source, reason] of [
		['import "@thinkrail/ui/button";', "creates forbidden"],
		['import "../../../scripts/extensionTestHost";', "escapes the extension package"],
		['import "./card.test";', "imports a test fixture"],
		['import type { ServerExtension } from "@thinkrail/extension-sdk/server";', "may use only"],
		['import type { WebExtension } from "@thinkrail/extension-api/web";', "creates forbidden"],
	] as const) {
		write(root, `${dir}/web/index.ts`, source);
		expect(moduleBoundaryViolations(root).join()).toContain(reason);
	}
});

test("accepts the published SDK's generation edges and a sample using only its public entries", () => {
	expect(moduleBoundaryViolations(publishedSdkFixture())).toEqual([]);
});

test.each([
	["apps/web/src/leak.ts", "@thinkrail/extension-sdk/web", "apps/web -> packages/extension-sdk"],
	[
		"packages/server/src/leak.ts",
		"@thinkrail/extension-sdk/server",
		"packages/server -> packages/extension-sdk",
	],
	[
		"apps/website/src/leak.ts",
		"@thinkrail/extension-sdk/web",
		"apps/website -> packages/extension-sdk",
	],
	[
		"apps/web/src/leak.ts",
		"@thinkrail/example-extension-sample/web/index",
		"apps/web -> extension-examples/sample",
	],
	[
		"packages/server/src/leak.ts",
		"../../../extension-examples/sample/server/index",
		"packages/server -> extension-examples/sample",
	],
	[
		"thinkrail-extensions/future/web/leak.ts",
		"@thinkrail/ui/button",
		"thinkrail-extensions/future -> packages/ui",
	],
])("%s cannot import %s", (file, specifier, edge) => {
	const root = publishedSdkFixture();
	write(root, file, `import ${JSON.stringify(specifier)};`);
	expect(moduleBoundaryViolations(root)).toEqual([
		`${file}: import ${JSON.stringify(specifier)} creates forbidden ${edge} edge`,
	]);
});

test("rejects manifest edges onto the SDK and the samples", () => {
	const root = publishedSdkFixture();
	write(
		root,
		"apps/website/package.json",
		JSON.stringify({
			name: "@thinkrail/website",
			dependencies: {
				"@thinkrail/extension-sdk": "workspace:*",
				"@thinkrail/example-extension-sample": "workspace:*",
			},
		}),
	);
	expect(moduleBoundaryViolations(root)).toEqual([
		"apps/website/package.json: dependencies.@thinkrail/example-extension-sample creates forbidden apps/website -> extension-examples/sample edge",
		"apps/website/package.json: dependencies.@thinkrail/extension-sdk creates forbidden apps/website -> packages/extension-sdk edge",
	]);
});

test.each([
	[
		"web/leak.ts",
		"@thinkrail/ui/button",
		"creates forbidden extension-examples/sample -> packages/ui edge",
	],
	[
		"web/leak.ts",
		"@thinkrail/extension-api/web",
		"creates forbidden extension-examples/sample -> packages/extension-api edge",
	],
	[
		"web/leak.ts",
		"@thinkrail/server",
		"creates forbidden extension-examples/sample -> packages/server edge",
	],
	["web/leak.ts", "@thinkrail/extension-sdk/src/builder/bundle", "may use only"],
	["web/leak.ts", "../../../packages/extension-sdk/src/shared", "may use only"],
	["web/leak.ts", "@thinkrail/extension-sdk/server", "may use only"],
	["web/leak.ts", "@thinkrail/extension-sdk/shared-modules.json", "may use only"],
	[
		"server/leak.ts",
		"@thinkrail/extension-sdk/web",
		"may use only @thinkrail/extension-sdk/server",
	],
	["web/leak.ts", "../server/index", "crosses extension web/server source halves"],
	["server/leak.ts", "../web/index", "crosses extension web/server source halves"],
	[
		"web/leak.ts",
		"@earendil-works/pi-ai",
		"creates forbidden pi value import in browser-safe sources",
	],
])("a sample's %s cannot import %s", (file, specifier, reason) => {
	const root = publishedSdkFixture();
	write(root, `extension-examples/sample/${file}`, `import ${JSON.stringify(specifier)};`);
	const violations = moduleBoundaryViolations(root);
	expect(violations).toHaveLength(1);
	expect(violations[0]).toStartWith(
		`extension-examples/sample/${file}: import ${JSON.stringify(specifier)}`,
	);
	expect(violations[0]).toContain(reason);
});

test.each([
	[
		"src/builder/bundle.ts",
		"@thinkrail/ui/button",
		"creates forbidden packages/extension-sdk -> packages/ui edge",
	],
	[
		"src/cli.ts",
		"@thinkrail/extension-api/web",
		"creates forbidden packages/extension-sdk -> packages/extension-api edge",
	],
	[
		"bin/launcher.js",
		"@thinkrail/resource-renderers",
		"creates forbidden packages/extension-sdk -> packages/resource-renderers edge",
	],
	[
		"tools/build.ts",
		"@thinkrail/server",
		"creates forbidden packages/extension-sdk -> packages/server edge",
	],
	[
		"src/types/web.ts",
		"@thinkrail/shared",
		"creates forbidden packages/extension-sdk -> packages/shared edge",
	],
	[
		"src/server.ts",
		"@earendil-works/pi-coding-agent",
		"creates forbidden pi value import in browser-safe sources",
	],
	[
		"tools/build.ts",
		"@earendil-works/pi-ai",
		"creates forbidden pi value import in browser-safe sources",
	],
])("the SDK's %s cannot import %s", (file, specifier, reason) => {
	const root = publishedSdkFixture();
	write(root, `packages/extension-sdk/${file}`, `import ${JSON.stringify(specifier)};`);
	expect(moduleBoundaryViolations(root)).toEqual([
		`packages/extension-sdk/${file}: import ${JSON.stringify(specifier)} ${reason}`,
	]);
});
