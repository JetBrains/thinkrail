import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
	AgentToolResult,
	ExtensionAPI,
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	LINK_KINDS,
	resolveSpecPath,
	SLICE_DIRECTIONS,
	SPEC_STATUSES,
	SPEC_TYPES,
} from "../core/index.ts";
import { registerSpecTools } from "./index.ts";

test("spec_grep pages by bytes without losing or repeating matches", async () => {
	await withRoot(async (root) => {
		const lines = Array.from({ length: 240 }, (_, i) => `needle ${i} ${"x".repeat(1000)}`);
		writeFileSync(
			join(root, "SPEC.md"),
			`---\nid: large\ntype: module-design\n---\n${lines.join("\n")}`,
		);
		const found: string[] = [];
		let offset = 0;
		for (let page = 0; page < 20; page++) {
			const result = await run("spec_grep", { pattern: "needle", offset }, root);
			expect(Buffer.byteLength(text(result))).toBeLessThanOrEqual(50 * 1024);
			const details = result.details as { matches: { snippet: string }[]; nextOffset?: number };
			found.push(...details.matches.map((match) => match.snippet));
			if (details.nextOffset === undefined) break;
			expect(details.nextOffset).toBeGreaterThan(offset);
			expect(text(result)).toContain(`offset: ${details.nextOffset}`);
			offset = details.nextOffset;
		}
		expect(found).toEqual(lines);
	});
});

test("an oversized spec match is preserved privately without changing its source", async () => {
	await withRoot(async (root) => {
		const line = `needle ${"🧪".repeat(20000)} END`;
		const source = `---\nid: large\ntype: module-design\n---\n${line}`;
		writeFileSync(join(root, "SPEC.md"), source);
		const result = await run("spec_grep", { pattern: "needle" }, root);
		expect(Buffer.byteLength(text(result))).toBeLessThanOrEqual(50 * 1024);
		const details = result.details as { output?: { fullOutputPath?: string } };
		const path = details.output?.fullOutputPath;
		expect(path).toBeDefined();
		if (!path) throw new Error("missing full output");
		try {
			expect(readFileSync(path, "utf8")).toContain(line);
			expect(readFileSync(join(root, "SPEC.md"), "utf8")).toBe(source);
			if (process.platform !== "win32") {
				expect(statSync(path).mode & 0o777).toBe(0o600);
				expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
			}
			expect(text(result)).toContain("byte ranges");
		} finally {
			rmSync(dirname(path), { recursive: true, force: true });
		}
	});
});

test("errors keep their model-facing failure status when the message is oversized", async () => {
	await withRoot(async (root) => {
		for (const size of [7, 60000]) {
			const result = await run("spec_get", { id: "x".repeat(size) }, root);
			const path = (result.details as { output?: { fullOutputPath?: string } }).output
				?.fullOutputPath;
			try {
				expect(result.isError).toBe(true);
				if (size === 7) expect(text(result)).toBe('Error: No spec with id "xxxxxxx".');
				else expect(text(result).split("\n")[0]).toBe("Error:");
				expect(Buffer.byteLength(text(result))).toBeLessThanOrEqual(50 * 1024);
			} finally {
				if (path) rmSync(dirname(path), { recursive: true, force: true });
			}
		}
	});
});

test("unavailable temporary storage preserves mutation outcomes and oversized errors", async () => {
	await withRoot(async (root) => {
		const keys = ["TMPDIR", "TMP", "TEMP"] as const;
		const original = keys.map((key) => process.env[key]);
		try {
			const notDirectory = join(root, "not-a-directory");
			writeFileSync(notDirectory, "fixture");
			for (const key of keys) process.env[key] = notDirectory;
			const id = "x".repeat(60000);
			const created = await run(
				"spec_create",
				{ path: "SPEC.md", id, type: "module-design", title: "Fixture" },
				root,
			);
			expect(created.isError).not.toBe(true);
			expect((created.details as { output: { captureFailed: boolean } }).output.captureFailed).toBe(
				true,
			);
			expect(readFileSync(join(root, "SPEC.md"), "utf8")).toContain(`id: ${id}`);
			expect(text(created)).toContain("Full output unavailable");
			expect(text(created)).toContain("do not repeat a mutation");
			const failed = await run("spec_get", { id: "missing".repeat(10000) }, root);
			expect(failed.isError).toBe(true);
			expect(text(failed)).toStartWith("Error:");
			expect(text(failed)).toContain("Full output unavailable");
			expect(Buffer.byteLength(text(failed))).toBeLessThanOrEqual(50 * 1024);
		} finally {
			for (const [index, key] of keys.entries()) {
				const value = original[index];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});
});

test("grep count limits are clamped and continuation keeps filters", async () => {
	await withRoot(async (root) => {
		writeFileSync(
			join(root, "SPEC.md"),
			`---\nid: many\ntype: module-design\ntags: [target]\n---\n${"needle\n".repeat(250)}`,
		);
		writeFileSync(
			join(root, "other.md"),
			"---\nid: other\ntype: module-design\n---\nneedle excluded",
		);
		const first = await run("spec_grep", { pattern: "needle", tag: "target", limit: 100000 }, root);
		expect((first.details as { matches: unknown[] }).matches).toHaveLength(200);
		expect((first.details as { nextOffset?: number }).nextOffset).toBe(200);
		const last = await run("spec_grep", { pattern: "needle", tag: "target", offset: 200 }, root);
		expect((last.details as { matches: unknown[] }).matches).toHaveLength(50);
		expect((last.details as { nextOffset?: number }).nextOffset).toBeUndefined();
		const invalid = await run("spec_grep", { pattern: "needle", offset: -1 }, root);
		expect(isError(invalid)).toBe(true);
		expect(text(invalid)).toBe("Error: Use a nonnegative integer offset.");
	});
});

test("large graph, node and validation text also remains bounded and file-backed", async () => {
	await withRoot(async (root) => {
		writeFileSync(
			join(root, "SPEC.md"),
			`---\nid: root\ntype: module-design\ntitle: ${"x".repeat(60000)}\nreferences: [${Array.from({ length: 2200 }, (_, i) => `missing-${i}`).join(", ")}]\n---\n`,
		);
		for (const [name, params] of [
			["spec_get", { id: "root" }],
			["spec_graph", { root: "root", direction: "subtree" }],
			["spec_validate", {}],
		] as const) {
			const result = await run(name, params, root);
			const path = (result.details as { output?: { fullOutputPath?: string } }).output
				?.fullOutputPath;
			try {
				expect(Buffer.byteLength(text(result))).toBeLessThanOrEqual(50 * 1024);
				expect(text(result).split("\n").length).toBeLessThanOrEqual(2000);
				expect(path).toBeDefined();
				if (!path) throw new Error("missing full output");
				expect(readFileSync(path, "utf8").length).toBeGreaterThan(50000);
			} finally {
				if (path) rmSync(dirname(path), { recursive: true, force: true });
			}
		}
	});
});

function foldsCase(): boolean {
	const probe = mkdtempSync(join(tmpdir(), "spec-probe-"));
	try {
		mkdirSync(join(probe, "CaseProbe"), { recursive: true });
		return existsSync(join(probe, "caseprobe"));
	} finally {
		rmSync(probe, { recursive: true, force: true });
	}
}

const caseFolding = test.skipIf(!foldsCase());
const windowsOnly = test.skipIf(process.platform !== "win32");

const tools = new Map<string, ToolDefinition>();
registerSpecTools({
	registerTool(tool: ToolDefinition) {
		tools.set(tool.name, tool);
	},
} as unknown as ExtensionAPI);

function run(
	name: string,
	params: Record<string, unknown>,
	cwd: string,
): Promise<AgentToolResult<unknown>> {
	const tool = tools.get(name);
	if (!tool) throw new Error(`missing tool: ${name}`);
	return tool.execute("call-1", params, undefined, undefined, {
		cwd,
	} as unknown as ExtensionToolContext);
}

function isError(result: AgentToolResult<unknown>): boolean {
	return typeof result.details === "object" && result.details !== null && "error" in result.details;
}

function paramEnum(toolName: string, prop: string): readonly string[] {
	const schema = tools.get(toolName)?.parameters as {
		properties?: Record<string, { enum?: string[] }>;
	};
	return schema.properties?.[prop]?.enum ?? [];
}

test("finite-vocabulary param schemas derive their enum from the core tuples", () => {
	expect(paramEnum("spec_create", "type")).toEqual([...SPEC_TYPES]);
	expect(paramEnum("spec_create", "status")).toEqual([...SPEC_STATUSES]);
	expect(paramEnum("spec_graph", "direction")).toEqual([...SLICE_DIRECTIONS]);
	expect(paramEnum("spec_graph", "edge")).toEqual([...LINK_KINDS]);
});

function text(result: AgentToolResult<unknown>): string {
	const block = result.content[0] as { text?: string } | undefined;
	return block?.text ?? "";
}

async function withRoot(fn: (root: string) => Promise<void>): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "spec-tools-"));
	try {
		await fn(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

async function seedGraph(root: string): Promise<void> {
	await run(
		"spec_create",
		{ path: "goal.md", id: "product", type: "goal-and-requirements", title: "Product" },
		root,
	);
	await run(
		"spec_create",
		{
			path: "architecture.md",
			id: "arch",
			type: "architecture-design",
			title: "Architecture",
			parent: "product",
		},
		root,
	);
	await run(
		"spec_create",
		{ path: "b/SPEC.md", id: "mod-b", type: "module-design", title: "Module B", parent: "arch" },
		root,
	);
	await run(
		"spec_create",
		{
			path: "a/SPEC.md",
			id: "mod-a",
			type: "module-design",
			title: "Module A",
			parent: "arch",
			dependsOn: ["mod-b"],
			references: ["arch"],
			tags: ["core"],
		},
		root,
	);
	await run(
		"spec_create",
		{
			path: "a/sub/SPEC.md",
			id: "sub-a",
			type: "submodule-design",
			title: "Sub A",
			parent: "mod-a",
			implements: ["mod-a"],
		},
		root,
	);
}

test("registers exactly the eight spec tools", () => {
	expect([...tools.keys()].sort()).toEqual([
		"spec_create",
		"spec_delete",
		"spec_get",
		"spec_graph",
		"spec_grep",
		"spec_search",
		"spec_update",
		"spec_validate",
	]);
});

function writeSpec(root: string, path: string, frontmatter: string, body: string): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), `---\n${frontmatter}\n---\n${body}`);
}

async function seedSections(root: string): Promise<void> {
	writeSpec(
		root,
		"agent/SPEC.md",
		"id: agent\ntype: module-design\ntitle: Agent sessions",
		"## Session titles\nrenameSession(sessionId, title) is the only durable chat-title writer.\n## Compaction\nOld turns are summarized when the context fills.\n",
	);
	writeSpec(
		root,
		"shell/SPEC.md",
		"id: shell\ntype: submodule-design\ntitle: Shell\nparent: agent\ntags: [ui]",
		"## Chat title controls\nA chat tab's menu gains Rename chat.\n",
	);
	writeSpec(
		root,
		"arch.md",
		"id: arch\ntype: architecture-design\ntitle: Architecture",
		"## Decisions\npi runs in-process; a fatal fault can take down the host.\n",
	);
}

test("spec_search lists ranked sections as path:line with the spec, heading and snippet", async () => {
	await withRoot(async (root) => {
		await seedSections(root);
		const result = await run("spec_search", { query: "renaming chat titles" }, root);
		const lines = text(result).split("\n");
		expect(lines[0]).toMatch(/^\d+ of \d+ matching section\(s\), best first:$/);
		expect(lines.slice(1, 3).sort()).toEqual([
			"agent/SPEC.md:6  Agent sessions › Session titles — renameSession(sessionId, title) is the only durable chat-title writer.",
			"shell/SPEC.md:8  Shell › Chat title controls — A chat tab's menu gains Rename chat.",
		]);
		const details = result.details as { hits: { path: string; line: number }[]; total: number };
		expect(
			details.hits
				.slice(0, 2)
				.map((hit) => `${hit.path}:${hit.line}`)
				.sort(),
		).toEqual(["agent/SPEC.md:6", "shell/SPEC.md:8"]);
		expect(details.total).toBe(details.hits.length);
	});
});

test("spec_search fuses several phrasings, marks partial matches, filters and clamps the limit", async () => {
	await withRoot(async (root) => {
		await seedSections(root);
		const fused = await run(
			"spec_search",
			{ query: ["subprocess isolation", "fatal fault host"] },
			root,
		);
		expect(text(fused).split("\n")[1]?.startsWith("arch.md:6  Architecture › Decisions")).toBe(
			true,
		);

		const partial = text(await run("spec_search", { query: "compaction zebra" }, root));
		expect(partial.split("\n")[1]?.endsWith("(1/2 words)")).toBe(true);

		const tagged = (await run("spec_search", { query: "chat", tag: "ui" }, root)).details as {
			hits: { path: string }[];
		};
		expect(tagged.hits.map((hit) => hit.path)).toEqual(["shell/SPEC.md"]);
		const typed = (await run("spec_search", { query: "chat", type: "module-design" }, root))
			.details as { hits: { path: string }[] };
		expect(typed.hits.every((hit) => hit.path === "agent/SPEC.md")).toBe(true);
		const children = (await run("spec_search", { query: "chat", parent: "agent" }, root))
			.details as { hits: { path: string }[] };
		expect(children.hits.map((hit) => hit.path)).toEqual(["shell/SPEC.md"]);

		const one = (await run("spec_search", { query: "chat", limit: 1 }, root)).details as {
			hits: unknown[];
			total: number;
		};
		expect(one.hits.length).toBe(1);
		expect(one.total).toBeGreaterThan(1);
		const many = (await run("spec_search", { query: "chat", limit: 999 }, root)).details as {
			hits: unknown[];
		};
		expect(many.hits.length).toBeLessThanOrEqual(25);
	});
});

test("spec_search says so when nothing matches and sees an edit on the next call", async () => {
	await withRoot(async (root) => {
		await seedSections(root);
		expect(text(await run("spec_search", { query: "zebra crossing" }, root))).toStartWith(
			"No matching sections.",
		);
		writeSpec(
			root,
			"zoo/SPEC.md",
			"id: zoo\ntype: module-design\ntitle: Zoo",
			"## Zebra\nA zebra crossing.\n",
		);
		const found = (await run("spec_search", { query: "zebra crossing" }, root)).details as {
			hits: { path: string; line: number }[];
		};
		expect(found.hits[0]).toMatchObject({ path: "zoo/SPEC.md", line: 6 });
	});
});

test("spec_get stays in the current workspace when nested worktrees carry the same id", async () => {
	await withRoot(async (root) => {
		writeFileSync(join(root, "SPEC.md"), "---\nid: goals\ntype: module-design\ntitle: Main\n---\n");
		for (const name of [".worktrees/issue-27", "branches/custom"]) {
			mkdirSync(join(root, name), { recursive: true });
			writeFileSync(join(root, name, ".git"), "gitdir: /elsewhere\n");
			writeFileSync(
				join(root, name, "SPEC.md"),
				"---\nid: goals\ntype: module-design\ntitle: Branch\n---\n",
			);
			const created = await run(
				"spec_create",
				{ path: `${name}/new.md`, id: "new", type: "module-design", title: "New" },
				root,
			);
			expect(created.isError).toBe(true);
			expect(existsSync(join(root, name, "new.md"))).toBe(false);
		}
		const got = await run("spec_get", { id: "goals" }, root);
		expect(got.isError).not.toBe(true);
		expect(got.details).toMatchObject({ path: "SPEC.md", title: "Main" });
		expect((await run("spec_validate", {}, root)).details).toMatchObject({ duplicateIds: [] });
	});
});

test("id tools report every conflicting path and never mutate an arbitrary duplicate", async () => {
	await withRoot(async (root) => {
		const spec = "---\nid: dup\ntype: module-design\ntitle: Original\n---\n";
		for (const path of ["one.md", "two.md"]) writeFileSync(join(root, path), spec);
		for (const [name, params] of [
			["spec_get", { id: "dup" }],
			["spec_graph", { root: "dup", direction: "subtree" }],
			["spec_update", { id: "dup", set: { title: "Changed" } }],
			["spec_delete", { id: "dup" }],
			["spec_create", { path: "three.md", id: "dup", type: "module-design", title: "New" }],
		] as const) {
			const result = await run(name, params, root);
			expect(result.isError).toBe(true);
			expect(text(result)).toContain('Duplicate spec id "dup"');
			expect(text(result)).toContain("one.md");
			expect(text(result)).toContain("two.md");
		}
		for (const path of ["one.md", "two.md"])
			expect(readFileSync(join(root, path), "utf8")).toBe(spec);
		expect(existsSync(join(root, "three.md"))).toBe(false);
		writeFileSync(
			join(root, "ref.md"),
			"---\nid: ref\ntype: module-design\nreferences: [dup]\n---\n",
		);
		expect((await run("spec_get", { id: "ref" }, root)).details).toMatchObject({
			links: [{ target: "dup", path: null }],
		});
		expect((await run("spec_validate", {}, root)).details).toMatchObject({
			duplicateIds: [{ id: "dup", paths: ["one.md", "two.md"] }],
		});
		rmSync(join(root, "two.md"));
		expect((await run("spec_get", { id: "dup" }, root)).details).toMatchObject({ path: "one.md" });
	});
});

test("spec_create scaffolds frontmatter + body; spec_get resolves it (no body)", async () => {
	await withRoot(async (root) => {
		const created = await run(
			"spec_create",
			{ path: "pkg/SPEC.md", id: "pkg", type: "module-design", title: "Pkg" },
			root,
		);
		expect(isError(created)).toBe(false);

		const file = readFileSync(join(root, "pkg/SPEC.md"), "utf8");
		expect(file).toContain("id: pkg");
		expect(file).toContain("type: module-design");
		expect(file).toContain("## Responsibility");
		expect(file).toContain("## Boundary");

		const got = await run("spec_get", { id: "pkg" }, root);
		expect(isError(got)).toBe(false);
		const d = got.details as { id: string; path: string; type: string };
		expect(d.id).toBe("pkg");
		expect(d.path).toBe("pkg/SPEC.md");
		expect(d.type).toBe("module-design");
	});
});

test("spec_create rejects a duplicate id and an existing path", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "pkg/SPEC.md", id: "pkg", type: "module-design", title: "P" },
			root,
		);
		expect(
			isError(
				await run(
					"spec_create",
					{ path: "other.md", id: "pkg", type: "task-spec", title: "Dup" },
					root,
				),
			),
		).toBe(true);
		expect(
			isError(
				await run(
					"spec_create",
					{ path: "pkg/SPEC.md", id: "x", type: "task-spec", title: "Exists" },
					root,
				),
			),
		).toBe(true);
	});
});

test("spec_create refuses a path the index could never see, and writes nothing", async () => {
	await withRoot(async (outer) => {
		const root = join(outer, "project");
		mkdirSync(root, { recursive: true });
		const rejected = [
			"../escape.md",
			"pkg/../../escape.md",
			"/tmp/escape.md",
			"notes/spec.txt",
			"node_modules/dep/SPEC.md",
			"",
		];
		let n = 0;
		for (const path of rejected) {
			const res = await run(
				"spec_create",
				{ path, id: `id-${n++}`, type: "module-design", title: "T" },
				root,
			);
			expect(isError(res)).toBe(true);
			const expected = resolveSpecPath(root, path);
			expect(text(res)).toContain((expected as { error: string }).error);
		}
		expect(existsSync(join(outer, "escape.md"))).toBe(false);
		expect(existsSync(join(root, "notes/spec.txt"))).toBe(false);
	});
});

windowsOnly("spec_create refuses Windows drive-relative and stream paths", async () => {
	await withRoot(async (root) => {
		let n = 0;
		for (const path of ["C:..\\..\\outside.md", "notes.txt:SPEC.md"]) {
			const result = await run(
				"spec_create",
				{ path, id: `windows-${n++}`, type: "task-spec", title: "Windows" },
				root,
			);
			expect(isError(result)).toBe(true);
			expect(text(result)).toContain("Windows drive or stream syntax");
		}
	});
});

caseFolding(
	"spec_create refuses a case alias of an ignored directory, and writes nothing",
	async () => {
		await withRoot(async (root) => {
			mkdirSync(join(root, "node_modules"), { recursive: true });

			const res = await run(
				"spec_create",
				{ path: "NODE_MODULES/SPEC.md", id: "aliased", type: "module-design", title: "A" },
				root,
			);
			expect(isError(res)).toBe(true);
			expect(existsSync(join(root, "node_modules", "SPEC.md"))).toBe(false);
		});
	},
);

test("spec_create writes nothing through a symlink, dangling leaf included", async () => {
	await withRoot(async (outer) => {
		const root = join(outer, "project");
		mkdirSync(join(outer, "elsewhere"), { recursive: true });
		mkdirSync(root, { recursive: true });
		symlinkSync(join(outer, "elsewhere"), join(root, "link"), "dir");
		symlinkSync(join(outer, "leaf.md"), join(root, "leaf.md"));

		for (const path of ["link/evil.md", "leaf.md"]) {
			const res = await run(
				"spec_create",
				{ path, id: `evil-${path}`, type: "module-design", title: "E" },
				root,
			);
			expect(isError(res)).toBe(true);
		}
		expect(existsSync(join(outer, "elsewhere", "evil.md"))).toBe(false);
		expect(existsSync(join(outer, "leaf.md"))).toBe(false);
	});
});

test("spec_create reports the canonical path the index will produce, not the caller's spelling", async () => {
	await withRoot(async (root) => {
		const res = await run(
			"spec_create",
			{ path: "./pkg/sub/../SPEC.md", id: "pkg", type: "module-design", title: "P" },
			root,
		);
		expect(isError(res)).toBe(false);
		expect(res.details).toMatchObject({ path: "pkg/SPEC.md" });
		expect(text(res)).toContain("pkg/SPEC.md");

		const got = await run("spec_get", { id: "pkg" }, root);
		expect(text(got)).toContain("path: pkg/SPEC.md");
	});
});

test("spec_create refuses params that would write a file born a non-spec", async () => {
	await withRoot(async (root) => {
		const res = await run(
			"spec_create",
			{ path: "blank.md", id: "", type: "module-design", title: "T" },
			root,
		);
		expect(isError(res)).toBe(true);
		expect(existsSync(join(root, "blank.md"))).toBe(false);
	});
});

test("spec_graph returns a bounded subtree; spec_grep searches within specs + metadata filter", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "pkg/SPEC.md", id: "pkg", type: "module-design", title: "Pkg" },
			root,
		);
		await run(
			"spec_create",
			{ path: "pkg/sub/SPEC.md", id: "sub", type: "submodule-design", title: "Sub", parent: "pkg" },
			root,
		);

		const slice = await run("spec_graph", { root: "pkg", direction: "subtree", depth: 1 }, root);
		const s = slice.details as { nodes: { id: string }[] };
		expect(s.nodes.map((n) => n.id).sort()).toEqual(["pkg", "sub"]);

		const grep = await run("spec_grep", { pattern: "Responsibility" }, root);
		const g = grep.details as { matches: { path: string }[] };
		expect(g.matches.length).toBeGreaterThan(0);

		const filtered = await run(
			"spec_grep",
			{ pattern: "Responsibility", type: "submodule-design" },
			root,
		);
		const f = filtered.details as { matches: { path: string }[] };
		expect(f.matches.length).toBeGreaterThan(0);
		expect(f.matches.every((m) => m.path.startsWith("pkg/sub"))).toBe(true);
	});
});

test("spec_update edits frontmatter only (body preserved); refuses protected + unknown id", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M" },
			root,
		);

		const upd = await run(
			"spec_update",
			{ id: "m", set: { title: "M v2" }, addList: { references: ["pkg"] } },
			root,
		);
		expect(isError(upd)).toBe(false);

		const file = readFileSync(join(root, "m/SPEC.md"), "utf8");
		expect(file).toContain("title: M v2");
		expect(file).toContain("references: [pkg]");
		expect(file).toContain("## Responsibility");

		expect(isError(await run("spec_update", { id: "m", remove: ["id"] }, root))).toBe(true);
		expect(isError(await run("spec_update", { id: "nope", set: { title: "x" } }, root))).toBe(true);
	});
});

test("spec_validate flags a dangling link then clean; spec_delete removes the file", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "a/SPEC.md", id: "a", type: "module-design", title: "A" },
			root,
		);
		await run("spec_update", { id: "a", addList: { "depends-on": ["ghost"] } }, root);

		const bad = await run("spec_validate", {}, root);
		const rb = bad.details as { danglingLinks: { target: string }[] };
		expect(rb.danglingLinks.some((l) => l.target === "ghost")).toBe(true);

		await run("spec_update", { id: "a", removeList: { "depends-on": ["ghost"] } }, root);
		const good = await run("spec_validate", {}, root);
		const rg = good.details as {
			danglingLinks: unknown[];
			duplicateIds: unknown[];
			parentCycles: unknown[];
		};
		expect(rg.danglingLinks.length + rg.duplicateIds.length + rg.parentCycles.length).toBe(0);

		expect(isError(await run("spec_delete", { id: "a" }, root))).toBe(false);
		expect(existsSync(join(root, "a/SPEC.md"))).toBe(false);
		expect(isError(await run("spec_get", { id: "a" }, root))).toBe(true);
	});
});

test("spec_create writes canonical frontmatter order with inline arrays into nested dirs", async () => {
	await withRoot(async (root) => {
		const res = await run(
			"spec_create",
			{
				path: "deep/nested/dir/SPEC.md",
				id: "m",
				type: "module-design",
				status: "active",
				title: "M",
				parent: "p",
				dependsOn: ["d1", "d2"],
				references: ["r1"],
				implements: ["i1"],
				covers: ["c1"],
				tags: ["t1", "t2"],
			},
			root,
		);
		expect(isError(res)).toBe(false);
		expect((res.details as { path: string }).path).toBe("deep/nested/dir/SPEC.md");

		const file = readFileSync(join(root, "deep/nested/dir/SPEC.md"), "utf8");
		const order = [
			"id: m",
			"type: module-design",
			"status: active",
			"title: M",
			"parent: p",
			"depends-on: [d1, d2]",
			"references: [r1]",
			"implements: [i1]",
			"covers: [c1]",
			"tags: [t1, t2]",
		];
		let last = -1;
		for (const line of order) {
			const idx = file.indexOf(line);
			expect(idx).toBeGreaterThan(last);
			last = idx;
		}
		expect(file).toContain("## Responsibility");
	});
});

test("spec_create scaffolds body headings by type (and none for an unknown type)", async () => {
	await withRoot(async (root) => {
		const cases: Array<[string, string, string[]]> = [
			[
				"architecture-design",
				"arch.md",
				["## Drivers", "## Decisions", "## Invariants", "## Out of scope"],
			],
			["goal-and-requirements", "goal.md", ["## Goal", "## Scope"]],
			["task-spec", "task.md", ["## Purpose", "## Open items"]],
		];
		let n = 0;
		for (const [type, path, headings] of cases) {
			await run("spec_create", { path, id: `id-${n++}`, type, title: "T" }, root);
			const file = readFileSync(join(root, path), "utf8");
			for (const h of headings) expect(file).toContain(h);
		}
		await run(
			"spec_create",
			{ path: "weird.md", id: "weird", type: "made-up-type", title: "W" },
			root,
		);
		expect(readFileSync(join(root, "weird.md"), "utf8")).not.toContain("## ");
	});
});

test("spec_get resolves forward and reverse links and marks a missing target", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		await run("spec_update", { id: "mod-b", addList: { references: ["ghost"] } }, root);

		const res = await run("spec_get", { id: "mod-a" }, root);
		expect(isError(res)).toBe(false);
		const d = res.details as {
			links: Array<{ kind: string; target: string; path: string | null }>;
			reverseLinks: Array<{ kind: string; target: string; path: string | null }>;
		};
		expect(d.links).toContainEqual({ kind: "parent", target: "arch", path: "architecture.md" });
		expect(d.links).toContainEqual({ kind: "depends-on", target: "mod-b", path: "b/SPEC.md" });
		expect(d.links).toContainEqual({ kind: "references", target: "arch", path: "architecture.md" });
		expect(d.reverseLinks).toContainEqual({
			kind: "parent",
			target: "sub-a",
			path: "a/sub/SPEC.md",
		});
		expect(d.reverseLinks).toContainEqual({
			kind: "implements",
			target: "sub-a",
			path: "a/sub/SPEC.md",
		});

		const bad = await run("spec_get", { id: "mod-b" }, root);
		expect(text(bad)).toContain("ghost");
		expect(text(bad)).toContain("(missing)");
	});
});

test("spec_get errors on an unknown id", async () => {
	await withRoot(async (root) => {
		expect(isError(await run("spec_get", { id: "nope" }, root))).toBe(true);
	});
});

test("spec_graph subtree is bounded by depth", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		const ids = async (depth: number) =>
			(
				(await run("spec_graph", { root: "arch", direction: "subtree", depth }, root)).details as {
					nodes: Array<{ id: string }>;
				}
			).nodes
				.map((node) => node.id)
				.sort();
		expect(await ids(1)).toEqual(["arch", "mod-a", "mod-b"]);
		expect(await ids(2)).toEqual(["arch", "mod-a", "mod-b", "sub-a"]);
	});
});

test("spec_graph ancestors climbs the parent chain to the root", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		const d = (await run("spec_graph", { root: "sub-a", direction: "ancestors", depth: 10 }, root))
			.details as { nodes: Array<{ id: string }> };
		expect(d.nodes.map((node) => node.id).sort()).toEqual(["arch", "mod-a", "product", "sub-a"]);
	});
});

test("spec_graph neighbors traverses a chosen edge and reverse (defaulting to depends-on)", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		const neighborIds = async (params: Record<string, unknown>) =>
			(
				(await run("spec_graph", { root: "mod-a", direction: "neighbors", ...params }, root))
					.details as { nodes: Array<{ id: string }> }
			).nodes
				.map((node) => node.id)
				.sort();
		expect(await neighborIds({ edge: "depends-on" })).toEqual(["mod-a", "mod-b"]);
		expect(await neighborIds({ edge: "implements" })).toEqual(["mod-a", "sub-a"]);
		expect(await neighborIds({})).toEqual(["mod-a", "mod-b"]);
	});
});

test("spec_graph errors on an unknown root and reports missing targets", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		expect(isError(await run("spec_graph", { root: "nope", direction: "subtree" }, root))).toBe(
			true,
		);

		await run("spec_update", { id: "mod-b", addList: { "depends-on": ["ghost"] } }, root);
		const res = await run(
			"spec_graph",
			{ root: "mod-b", direction: "neighbors", edge: "depends-on" },
			root,
		);
		expect((res.details as { missing: string[] }).missing).toContain("ghost");
		expect(text(res)).toContain("missing targets: ghost");
	});
});

test("spec_grep supports regex, case-sensitivity, and an empty result", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "arch.md", id: "arch", type: "architecture-design", title: "Architecture" },
			root,
		);
		const rx = (await run("spec_grep", { pattern: "^## D", regex: true }, root)).details as {
			matches: Array<{ snippet: string }>;
		};
		expect(rx.matches.map((m) => m.snippet).sort()).toEqual(["## Decisions", "## Drivers"]);

		const caseSensitive = (await run("spec_grep", { pattern: "drivers", ignoreCase: false }, root))
			.details as { matches: unknown[] };
		expect(caseSensitive.matches).toHaveLength(0);
		const caseInsensitive = (await run("spec_grep", { pattern: "drivers", ignoreCase: true }, root))
			.details as { matches: unknown[] };
		expect(caseInsensitive.matches).toHaveLength(1);

		expect(text(await run("spec_grep", { pattern: "zzz-not-here" }, root))).toBe("No matches.");
	});
});

test("spec_grep caps at limit and flags truncation only when more exist", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "arch.md", id: "arch", type: "architecture-design", title: "Architecture" },
			root,
		);
		const cut = await run("spec_grep", { pattern: "#", limit: 2 }, root);
		expect((cut.details as { matches: unknown[] }).matches).toHaveLength(2);
		expect((cut.details as { truncated: boolean }).truncated).toBe(true);
		expect(text(cut)).toContain("(truncated)");

		const all = await run("spec_grep", { pattern: "#", limit: 4 }, root);
		expect((all.details as { truncated: boolean }).truncated).toBe(false);
	});
});

test("spec_grep surfaces a malformed regex as an error, not a crash", async () => {
	await withRoot(async (root) => {
		await run("spec_create", { path: "a.md", id: "a", type: "module-design", title: "A" }, root);
		const res = await run("spec_grep", { pattern: "(unclosed", regex: true }, root);
		expect(isError(res)).toBe(true);
		expect(text(res)).toContain("Invalid search pattern");
	});
});

test("spec_grep narrows by each metadata filter (type / tag / parent / depends-on)", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "a/SPEC.md", id: "a", type: "module-design", title: "A", tags: ["core"] },
			root,
		);
		await run(
			"spec_create",
			{
				path: "b/SPEC.md",
				id: "b",
				type: "submodule-design",
				title: "B",
				parent: "a",
				dependsOn: ["a"],
				tags: ["ui"],
			},
			root,
		);
		const paths = async (filter: Record<string, unknown>) =>
			(
				(await run("spec_grep", { pattern: "Responsibility", ...filter }, root)).details as {
					matches: Array<{ path: string }>;
				}
			).matches
				.map((m) => m.path)
				.sort();
		expect(await paths({ type: "submodule-design" })).toEqual(["b/SPEC.md"]);
		expect(await paths({ tag: "core" })).toEqual(["a/SPEC.md"]);
		expect(await paths({ parent: "a" })).toEqual(["b/SPEC.md"]);
		expect(await paths({ dependsOn: "a" })).toEqual(["b/SPEC.md"]);
		expect(await paths({})).toEqual(["a/SPEC.md", "b/SPEC.md"]);
	});
});

test("spec_update sets/removes fields, dedupes/prunes links, and preserves multi-line prose", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M", parent: "p", tags: ["x"] },
			root,
		);
		const abs = join(root, "m/SPEC.md");
		writeFileSync(abs, `${readFileSync(abs, "utf8")}\nSome prose.\n\n- a bullet\n- another\n`);

		await run(
			"spec_update",
			{
				id: "m",
				set: { title: "M v2", parent: "p2" },
				remove: ["tags"],
				addList: { "depends-on": ["d1", "d1", "d2"], references: ["r1"] },
			},
			root,
		);
		await run("spec_update", { id: "m", removeList: { references: ["r1"] } }, root);

		const file = readFileSync(abs, "utf8");
		expect(file).toContain("title: M v2");
		expect(file).toContain("parent: p2");
		expect(file).not.toContain("tags:");
		expect(file).toContain("depends-on: [d1, d2]");
		expect(file).not.toContain("references:");
		expect(file).toContain("Some prose.");
		expect(file).toContain("- a bullet");
		expect(file).toContain("- another");
	});
});

test("spec_update can rewrite type via set but never removes id/type", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M" },
			root,
		);
		await run("spec_update", { id: "m", set: { type: "submodule-design" } }, root);
		expect((await run("spec_get", { id: "m" }, root)).details as { type: string }).toMatchObject({
			type: "submodule-design",
		});
		expect(isError(await run("spec_update", { id: "m", remove: ["type"] }, root))).toBe(true);
		expect(isError(await run("spec_update", { id: "m", remove: ["id"] }, root))).toBe(true);
	});
});

test("spec_update never un-specs: rejects renaming id via set and blanking id/type", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M" },
			root,
		);
		expect(isError(await run("spec_update", { id: "m", set: { id: "m2" } }, root))).toBe(true);
		expect(isError(await run("spec_update", { id: "m", set: { type: "" } }, root))).toBe(true);
		const file = readFileSync(join(root, "m/SPEC.md"), "utf8");
		expect(file).toContain("id: m");
		expect(file).toContain("type: module-design");
	});
});

test("spec_delete errors on an unknown id and leaves a dangling link behind", async () => {
	await withRoot(async (root) => {
		await seedGraph(root);
		expect(isError(await run("spec_delete", { id: "ghost" }, root))).toBe(true);

		expect(isError(await run("spec_delete", { id: "mod-b" }, root))).toBe(false);
		expect(existsSync(join(root, "b/SPEC.md"))).toBe(false);

		const report = (await run("spec_validate", {}, root)).details as {
			danglingLinks: Array<{ from: string; target: string; kind: string }>;
		};
		expect(
			report.danglingLinks.some(
				(l) => l.from === "mod-a" && l.target === "mod-b" && l.kind === "depends-on",
			),
		).toBe(true);
	});
});

test("spec_validate: clean graph, then dangling links across every kind", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "a/SPEC.md", id: "a", type: "module-design", title: "A" },
			root,
		);
		expect(text(await run("spec_validate", {}, root))).toContain("valid: no issues");

		await run(
			"spec_update",
			{
				id: "a",
				set: { parent: "ghost-parent" },
				addList: {
					"depends-on": ["ghost-dep"],
					references: ["ghost-ref"],
					implements: ["ghost-impl"],
				},
			},
			root,
		);
		const r = (await run("spec_validate", {}, root)).details as {
			danglingLinks: Array<{ kind: string; target: string }>;
		};
		expect(r.danglingLinks.map((l) => `${l.kind}:${l.target}`).sort()).toEqual([
			"depends-on:ghost-dep",
			"implements:ghost-impl",
			"parent:ghost-parent",
			"references:ghost-ref",
		]);
	});
});

test("spec_validate: duplicate ids and parent cycles from pre-existing files", async () => {
	await withRoot(async (root) => {
		writeFileSync(join(root, "b1.md"), "---\nid: b\ntype: module-design\ntitle: B1\n---\n");
		writeFileSync(join(root, "b2.md"), "---\nid: b\ntype: module-design\ntitle: B2\n---\n");
		writeFileSync(
			join(root, "c1.md"),
			"---\nid: c1\ntype: module-design\ntitle: C1\nparent: c2\n---\n",
		);
		writeFileSync(
			join(root, "c2.md"),
			"---\nid: c2\ntype: module-design\ntitle: C2\nparent: c1\n---\n",
		);

		const res = await run("spec_validate", {}, root);
		const r = res.details as {
			duplicateIds: Array<{ id: string; paths: string[] }>;
			parentCycles: Array<{ ids: string[] }>;
		};
		expect(r.duplicateIds.some((d) => d.id === "b" && d.paths.length === 2)).toBe(true);
		expect(r.parentCycles.some((c) => [...c.ids].sort().join(",") === "c1,c2")).toBe(true);
		expect(text(res)).toContain("Duplicate ids");
		expect(text(res)).toContain("Parent cycles");
	});
});

test("spec_update manages covers/tags lists (append, dedupe, prune) via addList/removeList", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M", tags: ["a"] },
			root,
		);
		await run(
			"spec_update",
			{ id: "m", addList: { tags: ["a", "b"], covers: ["c1", "c2"] } },
			root,
		);
		const abs = join(root, "m/SPEC.md");
		expect(readFileSync(abs, "utf8")).toContain("covers: [c1, c2]");
		expect(readFileSync(abs, "utf8")).toContain("tags: [a, b]");

		await run("spec_update", { id: "m", removeList: { tags: ["a"] } }, root);
		expect(readFileSync(abs, "utf8")).toContain("tags: [b]");

		await run("spec_update", { id: "m", removeList: { covers: ["c1", "c2"] } }, root);
		expect(readFileSync(abs, "utf8")).not.toContain("covers:");
	});
});

test("spec_update rejects set on a list field and preserves comments + non-dialect fields", async () => {
	await withRoot(async (root) => {
		await run(
			"spec_create",
			{ path: "m/SPEC.md", id: "m", type: "module-design", title: "M" },
			root,
		);
		const abs = join(root, "m/SPEC.md");
		writeFileSync(
			abs,
			readFileSync(abs, "utf8").replace("title: M\n", "title: M\nowner:\n  name: bob # keep me\n"),
		);

		expect(isError(await run("spec_update", { id: "m", set: { tags: "a, b" } }, root))).toBe(true);

		await run("spec_update", { id: "m", addList: { tags: ["t"] } }, root);
		const file = readFileSync(abs, "utf8");
		expect(file).toContain("owner:");
		expect(file).toContain("name: bob");
		expect(file).toContain("# keep me");
		expect(file).toContain("tags: [t]");
	});
});
