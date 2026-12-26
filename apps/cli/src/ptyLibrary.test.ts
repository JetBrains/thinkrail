import { afterAll, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolveBuildRuntimeSources } from "@thinkrail/server/build-support";
import { stagePtyLibrary } from "./ptyLibrary";

const onLinux = test.skipIf(process.platform !== "linux");
const base = realpathSync(mkdtempSync(join(tmpdir(), "thinkrail-pty-")));
chmodSync(base, 0o755);
const { ptyLibraries } = resolveBuildRuntimeSources();
const library = {
	name: "librust_pty.so",
	version: "v1",
	bytes: readFileSync(ptyLibraries[process.arch === "arm64" ? "linux-arm64" : "linux-x64"]),
};

afterAll(() => rmSync(base, { recursive: true, force: true }));

function folder(name: string, mode = 0o700): string {
	const path = join(base, name);
	mkdirSync(path);
	chmodSync(path, mode);
	return path;
}

onLinux("the library is written once, for its owner only, one folder per version", () => {
	const root = folder("own");
	const path = stagePtyLibrary(library, root);
	expect(path).toBe(join(root, "pty", "v1", "librust_pty.so"));
	const written = statSync(path ?? "");
	expect(written.mode & 0o777).toBe(0o600);
	expect(stagePtyLibrary(library, root)).toBe(path);
	expect(statSync(path ?? "").ino).toBe(written.ino);
	expect(readdirSync(dirname(path ?? ""))).toEqual(["librust_pty.so"]);
	expect(stagePtyLibrary({ ...library, version: "v2" }, root)).toBe(
		join(root, "pty", "v2", "librust_pty.so"),
	);
});

onLinux("a file with other content is replaced before it is used", () => {
	const root = folder("changed");
	const path = stagePtyLibrary(library, root) ?? "";
	writeFileSync(path, "something else");
	expect(stagePtyLibrary(library, root)).toBe(path);
	expect(readFileSync(path).equals(library.bytes)).toBe(true);
});

onLinux(
	"a folder reached over a link is answered by its real path, so the link cannot be moved later",
	() => {
		const open = folder("shared", 0o777);
		const real = folder("real");
		symlinkSync(real, join(open, "cache"));
		expect(stagePtyLibrary(library, join(open, "cache"))).toBe(
			join(real, "pty", "v1", "librust_pty.so"),
		);
	},
);

/** A cache a group may write to, in a home folder with this mode. */
function groupCache(name: string, home: number): string {
	folder(name, home);
	return folder(join(name, "cache"), 0o770);
}

onLinux("a folder a group may write to is used only where the group cannot reach it", () => {
	expect(stagePtyLibrary(library, groupCache("home-open", 0o750))).toBeNull();
	expect(stagePtyLibrary(library, groupCache("home-closed", 0o700))).not.toBeNull();
});

onLinux(
	"a folder that another user could change, or a library that does not load, is not used",
	() => {
		expect(stagePtyLibrary(library, folder("open", 0o777))).toBeNull();
		const someoneElse = (process.getuid?.() ?? 0) + 1;
		expect(stagePtyLibrary(library, folder("foreign"), someoneElse)).toBeNull();
		const broken = { ...library, bytes: new TextEncoder().encode("not a library") };
		expect(stagePtyLibrary(broken, folder("broken"))).toBeNull();
		writeFileSync(join(base, "file"), "");
		expect(stagePtyLibrary(library, join(base, "file"))).toBeNull();
	},
);
