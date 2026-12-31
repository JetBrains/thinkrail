import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ExtensionSessionServices, ServerExtension } from "@thinkrail/extension-api/server";
import { resolveBuildRuntimeSources } from "./buildSupport";

const { externalModules } = resolveBuildRuntimeSources();
const outdir = mkdtempSync(join(tmpdir(), "thinkrail-bundled-mermaid-"));
let bundle = "";
let tool: Pick<ToolDefinition, "execute"> | undefined;

const services: ExtensionSessionServices = {
	expectToolResponse: () => {},
	awaitToolResponse: async () => ({ kind: "deferred" }),
	setting: () => false,
	workspaceFiles: {
		check: async () => {},
		checkArtifacts: async (paths) => paths.map((path) => ({ path })),
		scratchDir: "",
		artifactsDir: "",
		ensureArtifactsDir: async () => {},
	},
};

function draw(mermaid: string) {
	if (!tool) throw new Error("the bundled extension registered no tool");
	return tool.execute("id", { type: "diagram", mermaid }, undefined, undefined, undefined as never);
}

beforeAll(async () => {
	const built = await Bun.build({
		entrypoints: [Bun.resolveSync("@thinkrail/ext-visualize/server", import.meta.dir)],
		target: "bun",
		external: [...externalModules],
		outdir,
	});
	const path = built.outputs[0]?.path;
	if (!path) throw new Error("the visualize extension did not bundle");
	bundle = readFileSync(path, "utf8");
	const extension: ServerExtension = (await import(path)).default;
	const registerTool = (definition: Pick<ToolDefinition, "execute">) => {
		tool = definition;
	};
	extension.sessionExtensions?.(services)[0]?.({ registerTool } as unknown as ExtensionAPI);
});

afterAll(() => rmSync(outdir, { recursive: true, force: true }));

test("every excluded module still names one lazily imported mermaid module", () => {
	const lazy = [...bundle.matchAll(/\bimport\("([^"]+)"\)/g)].map((match) => match[1] ?? "");
	for (const pattern of externalModules) {
		const glob = new Bun.Glob(pattern);
		expect([pattern, lazy.filter((path) => glob.match(path)).length]).toEqual([pattern, 1]);
	}
	expect(bundle).not.toMatch(/\bfrom "(katex|\.\/)/);
});

test.each([
	["flowchart with math", 'flowchart LR\n A["$$x^2$$"] --> B'],
	["flowchart with elk layout", "---\nconfig:\n  layout: elk\n---\nflowchart LR\n A --> B"],
	["sequence", "sequenceDiagram\n A->>B: hi"],
	["class", "classDiagram\n A <|-- B"],
	["state", "stateDiagram-v2\n [*] --> A"],
	["er", "erDiagram\n A ||--o{ B : has"],
	["gantt", "gantt\n section S\n a :a1, 2024-01-01, 3d"],
	["mindmap", "mindmap\n root\n  a"],
	["architecture", "architecture-beta\n service a(server)[A]"],
	["swimlane", "swimlane-beta\n A --> B"],
	["pie", 'pie\n "a": 1'],
])("the bundled validator accepts a valid %s diagram", async (_name, source) => {
	await expect(draw(source)).resolves.toBeDefined();
});

test("the bundled validator still rejects invalid syntax", async () => {
	await expect(draw("flowchart LR\n A -->")).rejects.toThrow(/invalid Mermaid syntax/);
});
