import { expect, test } from "bun:test";
import { join } from "node:path";
import { launcherMainJsPath, patchElectrobunLauncherArgv } from "./launcherArgvPatch";

const workerCall = "new Worker(appEntrypointPath, {});";
const patchedWorkerCall = "new Worker(appEntrypointPath, { argv: process.argv.slice(2) });";

test("forwards launcher arguments into Electrobun's Bun worker", () => {
	const source = `import x from "y";\n  ${workerCall}\nrun();\n`;
	expect(patchElectrobunLauncherArgv(source)).toBe(
		`import x from "y";\n  ${patchedWorkerCall}\nrun();\n`,
	);
});

test("the patch is idempotent and refuses an unexpected launcher shape", () => {
	const patched = `before\n${patchedWorkerCall}\nafter\n`;
	expect(patchElectrobunLauncherArgv(patched)).toBe(patched);
	for (const source of ["", `${workerCall}\n${workerCall}`, "new Worker(other, {});"]) {
		expect(() => patchElectrobunLauncherArgv(source)).toThrow("update the argv patch");
	}
});

test("the packaged launcher's main.js path follows the platform bundle layout", () => {
	expect(launcherMainJsPath(join("/build", "ThinkRail-dev"), "linux")).toBe(
		join("/build", "ThinkRail-dev", "Resources", "main.js"),
	);
	expect(launcherMainJsPath(join("/build", "ThinkRail-dev"), "win")).toBe(
		join("/build", "ThinkRail-dev", "Resources", "main.js"),
	);
	expect(launcherMainJsPath(join("/build", "ThinkRail-dev"), "macos")).toBe(
		join(`${join("/build", "ThinkRail-dev")}.app`, "Contents", "Resources", "main.js"),
	);
});
