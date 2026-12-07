import { expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { spawnSyncCaptured } from "@thinkrail/shared/spawn";
import { prepareWindowsModelPath, reapModelAliases, windowsShortPath } from "./engine";

const windows = process.platform === "win32";

interface Fixture {
	root: string;
	base: string;
	modelPath: string;
}

function withFixture(run: (fixture: Fixture) => void | Promise<void>): () => Promise<void> {
	return async () => {
		const root = realpathSync.native(mkdtempSync(join(tmpdir(), "speech-alias-")));
		try {
			const models = join(root, "Герман", "models");
			mkdirSync(models, { recursive: true });
			const modelPath = join(models, "model.gguf");
			writeFileSync(modelPath, "GGUF-BODY");
			const base = join(root, "base");
			mkdirSync(base);
			await run({ root, base, modelPath });
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	};
}

const isAscii = (path: string) => [...path].every((ch) => ch.charCodeAt(0) <= 0x7f);
const system32 = (exe: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe);

function junctionAlias(modelPath: string, base: string) {
	return prepareWindowsModelPath(modelPath, { shortPath: () => null, aliasBases: [base] });
}

function aclEntries(path: string): string[] {
	const out = spawnSyncCaptured([system32("icacls.exe"), path]).stdout;
	const [first = "", ...rest] = out.split(/\r?\n/);
	expect(first.startsWith(path)).toBe(true);
	const entries = [first.slice(path.length).trim()];
	for (const line of rest) {
		if (!/^\s+\S/.test(line)) break;
		entries.push(line.trim());
	}
	return entries.map((entry) => entry.toLowerCase());
}

test.skipIf(!windows)(
	"a non-ASCII model path reaches the engine as a readable ASCII path",
	withFixture(({ base, modelPath }) => {
		const prepared = prepareWindowsModelPath(modelPath, { aliasBases: [base] });
		expect(isAscii(prepared.path)).toBe(true);
		expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");
		prepared.cleanup();
		expect(readdirSync(base)).toEqual([]);
		expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
	}),
);

test.skipIf(!windows)(
	"the fallback is a real junction inside a parent only the current user can open",
	withFixture(({ base, modelPath }) => {
		const prepared = junctionAlias(modelPath, base);
		const link = dirname(prepared.path);
		const parent = dirname(link);
		expect(dirname(parent)).toBe(base);
		expect(isAscii(prepared.path)).toBe(true);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");
		const user = spawnSyncCaptured([system32("whoami.exe")])
			.stdout.trim()
			.toLowerCase();
		expect(aclEntries(parent)).toEqual([`${user}:(oi)(ci)(f)`]);
		prepared.cleanup();
	}),
);

test.skipIf(!windows)(
	"cleanup removes the junction and its parent but never the model",
	withFixture(({ base, modelPath }) => {
		const prepared = junctionAlias(modelPath, base);
		const link = dirname(prepared.path);
		prepared.cleanup();
		expect(existsSync(link)).toBe(false);
		expect(existsSync(dirname(link))).toBe(false);
		expect(readdirSync(dirname(modelPath))).toEqual([basename(modelPath)]);
		expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
	}),
);

test.skipIf(!windows)(
	"reapModelAliases removes a dead host's alias and keeps a live host's",
	withFixture(async ({ base, modelPath }) => {
		const exited = Bun.spawn([process.execPath, "-e", ""]);
		await exited.exited;
		const ownedBy = (pid: number) => {
			const parent = dirname(dirname(junctionAlias(modelPath, base).path));
			const renamed = parent.replace(
				`thinkrail-speech-${process.pid}-`,
				`thinkrail-speech-${pid}-`,
			);
			renameSync(parent, renamed);
			return renamed;
		};
		const dead = ownedBy(exited.pid);
		const live = ownedBy(process.ppid);

		reapModelAliases({ aliasBases: [base] });

		expect(existsSync(dead)).toBe(false);
		expect(readFileSync(join(live, "model", basename(modelPath)), "utf8")).toBe("GGUF-BODY");
		expect(readdirSync(dirname(modelPath))).toEqual([basename(modelPath)]);
	}),
);

test.skipIf(!windows)(
	"windowsShortPath names an existing path and nothing for a missing one",
	withFixture(({ root }) => {
		const short = windowsShortPath(root);
		expect(short).not.toBeNull();
		expect(realpathSync.native(short ?? "").toLowerCase()).toBe(root.toLowerCase());
		expect(windowsShortPath(join(root, "missing"))).toBeNull();
	}),
);
