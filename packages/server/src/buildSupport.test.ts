import { expect, test } from "bun:test";
import { basename, dirname } from "node:path";
import { resolveBuildRuntimeSources } from "./buildSupport";

test("runtime source manifest covers the launcher artifact surface", () => {
	const sources = resolveBuildRuntimeSources();
	expect(sources.extensions.map((extension) => extension.specifier)).toEqual([
		"pi-spec-graph/index.ts",
		"pi-thinkrail-workflow/index.ts",
		"pi-todos/index.ts",
	]);
	expect(sources.skillRoots.map(({ source, route }) => [basename(dirname(source)), route])).toEqual(
		[
			["spec-graph", "host"],
			["pi-thinkrail-workflow", "host"],
			["pi-todos", "host"],
			["server", "host"],
			["web-access", "extensions/web-access"],
		],
	);
	expect(
		Object.fromEntries(
			Object.entries(sources.ptyLibraries).map(([target, path]) => [target, basename(path)]),
		),
	).toEqual({
		"darwin-arm64": "librust_pty_arm64.dylib",
		"darwin-x64": "librust_pty.dylib",
		"linux-arm64": "librust_pty_arm64.so",
		"linux-x64": "librust_pty.so",
		"win32-x64": "rust_pty.dll",
	});
	expect(basename(sources.trashHelpers.macos)).toBe("macos-trash");
	expect(basename(sources.trashHelpers.windows)).toBe("windows-trash.exe");
});
