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
import { dirname, join } from "node:path";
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

function linkAlias(modelPath: string, base: string) {
	return prepareWindowsModelPath(modelPath, { shortPath: () => null, aliasBases: [base] });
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
	"the fallback is a real hard link to the model file, never a link that could be redirected",
	withFixture(({ base, modelPath }) => {
		const prepared = linkAlias(modelPath, base);
		expect(dirname(prepared.path)).toBe(base);
		expect(isAscii(prepared.path)).toBe(true);
		const alias = lstatSync(prepared.path, { bigint: true });
		const model = lstatSync(modelPath, { bigint: true });
		expect(alias.isFile()).toBe(true);
		expect(alias.isSymbolicLink()).toBe(false);
		expect([alias.dev, alias.ino, alias.nlink]).toEqual([model.dev, model.ino, 2n]);
		expect(readFileSync(prepared.path, "utf8")).toBe("GGUF-BODY");
		prepared.cleanup();
	}),
);

test.skipIf(!windows)(
	"cleanup removes the alias name and never the model",
	withFixture(({ base, modelPath }) => {
		const prepared = linkAlias(modelPath, base);
		prepared.cleanup();
		expect(readdirSync(base)).toEqual([]);
		expect(lstatSync(modelPath).nlink).toBe(1);
		expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
	}),
);

test.skipIf(!windows)(
	"reapModelAliases removes a dead host's alias and keeps a live host's",
	withFixture(async ({ base, modelPath }) => {
		const exited = Bun.spawn([process.execPath, "-e", ""]);
		await exited.exited;
		const ownedBy = (pid: number) => {
			const alias = linkAlias(modelPath, base).path;
			const renamed = alias.replace(`thinkrail-speech-${process.pid}-`, `thinkrail-speech-${pid}-`);
			renameSync(alias, renamed);
			return renamed;
		};
		const dead = ownedBy(exited.pid);
		const live = ownedBy(process.ppid);

		reapModelAliases({ aliasBases: [base] });

		expect(existsSync(dead)).toBe(false);
		expect(readFileSync(live, "utf8")).toBe("GGUF-BODY");
		expect(readFileSync(modelPath, "utf8")).toBe("GGUF-BODY");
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
