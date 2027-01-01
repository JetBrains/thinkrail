import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const desktopDir = resolve(import.meta.dir, "..");
const workerCall = "new Worker(appEntrypointPath, {});";
const patchedWorkerCall = "new Worker(appEntrypointPath, { argv: process.argv.slice(2) });";

function runPostBuild(args: {
	buildDir: string;
	env?: Record<string, string>;
}): ReturnType<typeof Bun.spawnSync> {
	return Bun.spawnSync([process.execPath, resolve(desktopDir, "postBuild.ts")], {
		cwd: desktopDir,
		env: {
			...process.env,
			ELECTROBUN_BUILD_DIR: args.buildDir,
			ELECTROBUN_APP_NAME: "ThinkRail",
			ELECTROBUN_BUILD_ENV: "dev",
			ELECTROBUN_OS: "linux",
			ELECTROBUN_WRAPPER_BUNDLE_PATH: "",
			...args.env,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
}

test("postBuild patches the packaged launcher's worker call and fails without it", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-post-build-"));
	try {
		const resources = join(root, "ThinkRail-dev", "Resources");
		mkdirSync(resources, { recursive: true });
		writeFileSync(join(resources, "main.js"), `const run = ${workerCall}\nrun();\n`);
		const result = runPostBuild({ buildDir: root });
		expect(result.exitCode).toBe(0);
		expect(readFileSync(join(resources, "main.js"), "utf8")).toBe(
			`const run = ${patchedWorkerCall}\nrun();\n`,
		);
		writeFileSync(join(resources, "main.js"), "// unexpected launcher\n");
		const rejected = runPostBuild({ buildDir: root });
		expect(rejected.exitCode).not.toBe(0);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("postWrap skips the argv patch for the self-extracting macOS wrapper", () => {
	const root = mkdtempSync(join(tmpdir(), "thinkrail-post-wrap-"));
	try {
		const bundle = join(root, "ThinkRail-dev");
		const result = runPostBuild({
			buildDir: root,
			env: { ELECTROBUN_WRAPPER_BUNDLE_PATH: bundle },
		});
		expect(result.exitCode).toBe(0);
		expect(result.stderr?.toString()).toBe("");
		const resources = join(bundle, "Resources");
		mkdirSync(resources, { recursive: true });
		writeFileSync(join(resources, "main.js"), "// wrapper has no payload worker\n");
		const skipped = runPostBuild({
			buildDir: root,
			env: { ELECTROBUN_WRAPPER_BUNDLE_PATH: bundle },
		});
		expect(skipped.exitCode).toBe(0);
		expect(readFileSync(join(resources, "main.js"), "utf8")).toBe(
			"// wrapper has no payload worker\n",
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
