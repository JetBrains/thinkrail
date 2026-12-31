import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Rolldown } from "vite";
import { hashedAssets } from "./hashedAssets";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "thinkrail-hashed-assets-"));
	mkdirSync(join(root, "src"));
	writeFileSync(
		join(root, "index.html"),
		'<script type="module" src="/src/main.js"></script><link rel="stylesheet" href="/src/main.css">',
	);
	writeFileSync(join(root, "src", "main.css"), "body { color: red }");
	writeFileSync(join(root, "src", "job.js"), 'postMessage("done");');
	writeFileSync(
		join(root, "src", "main.js"),
		'new Worker(new URL("./job.js", import.meta.url), { type: "module" }); import("./page.js");',
	);
	writeFileSync(join(root, "src", "page.js"), 'console.log("page");');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function buildWith(names: {
	readonly chunk?: string;
	readonly asset?: string | ((asset: Rolldown.PreRenderedAsset) => string);
	readonly worker?: string;
}): Promise<{ listed: string[]; emitted: string[] }> {
	const hashed = hashedAssets();
	await build({
		root,
		configFile: false,
		logLevel: "silent",
		plugins: [
			hashed.app,
			{
				name: "fixed-name",
				generateBundle() {
					this.emitFile({ type: "asset", fileName: "assets/fixed-ChatView.txt", source: "fixed" });
					this.emitFile({
						type: "asset",
						name: "config.json",
						fileName: "assets/config.json",
						source: "{}",
					});
				},
			},
		],
		worker: {
			format: "es",
			plugins: () => [hashed.worker()],
			...(names.worker ? { rolldownOptions: { output: { entryFileNames: names.worker } } } : {}),
		},
		build: {
			rolldownOptions: {
				output: {
					...(names.chunk ? { chunkFileNames: names.chunk } : {}),
					...(names.asset ? { assetFileNames: names.asset } : {}),
				},
			},
		},
	});
	const dist = join(root, "dist");
	return {
		listed: JSON.parse(readFileSync(join(dist, "hashed-assets.json"), "utf8")) as string[],
		emitted: readdirSync(join(dist, "assets")).map((name) => `assets/${name}`),
	};
}

test("lists every hashed script, style and worker, and no file with a fixed name", async () => {
	const { listed, emitted } = await buildWith({});
	expect(emitted.some((name) => name.startsWith("assets/job-"))).toBe(true);
	const fixed = ["assets/config.json", "assets/fixed-ChatView.txt"];
	expect(emitted).toEqual(expect.arrayContaining(fixed));
	expect(listed).toEqual(emitted.filter((name) => !fixed.includes(name)).sort());
});

test("leaves out scripts, styles and workers that a build names without a hash", async () => {
	const { listed, emitted } = await buildWith({
		chunk: "assets/chunk-[name].js",
		asset: "assets/[name][extname]",
		worker: "assets/chunk-[name].js",
	});
	expect(emitted).toContain("assets/chunk-job.js");
	expect(emitted).toContain("assets/chunk-page.js");
	expect(listed).toEqual([expect.stringMatching(/^assets\/index-.+\.js$/)]);
});

test("leaves out an asset that shares its source name with one named without a hash", async () => {
	for (const folder of ["defaults", "runtime"]) {
		mkdirSync(join(root, "src", folder));
		writeFileSync(join(root, "src", folder, "config.json"), JSON.stringify({ folder }));
	}
	writeFileSync(
		join(root, "src", "page.js"),
		`import first from "./defaults/config.json?url&no-inline";
import second from "./runtime/config.json?url&no-inline";
console.log(first, second);`,
	);
	const { listed, emitted } = await buildWith({
		asset: ({ originalFileNames }) =>
			originalFileNames.some((name) => name.includes("runtime"))
				? "assets/[name][extname]"
				: "assets/[name]-[hash][extname]",
	});
	expect(emitted).toContain("assets/config.json");
	expect(emitted.filter((name) => name.startsWith("assets/config")).length).toBe(2);
	expect(listed.filter((name) => name.startsWith("assets/config"))).toEqual([]);
	expect(listed.some((name) => name.endsWith(".css"))).toBe(true);
});
