import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MANIFEST = "stable-win-x64-update.json";
type Identity = { version: string; sha: string; channel: "stable" };
type Asset = { artifact: string; sha256: string };
type Manifest = {
	schemaVersion: number;
	identifier: string;
	channel: string;
	platform: string;
	arch: string;
	version: string;
	hash: string;
	artifact: { file: string };
	commit?: string;
};

function readManifest(metadata: Identity, path: string, published: boolean): Manifest {
	const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (typeof raw !== "object" || raw === null) throw new Error("Invalid update manifest");
	const manifest = raw as Manifest;
	if (
		manifest.schemaVersion !== 1 ||
		manifest.identifier !== "ai.thinkrail.app" ||
		manifest.channel !== "stable" ||
		manifest.platform !== "win" ||
		manifest.arch !== "x64" ||
		manifest.version !== metadata.version ||
		typeof manifest.hash !== "string" ||
		!/^[a-z0-9]{1,13}$/.test(manifest.hash) ||
		manifest.artifact?.file !==
			(published
				? `stable-win-x64-${manifest.hash}.tar.zst`
				: "stable-win-x64-oh-my-thinkrail.tar.zst") ||
		(published && manifest.commit !== metadata.sha)
	)
		throw new Error("Update manifest identity mismatch");
	return manifest;
}

function tarOutput(args: string[]): string {
	const result = Bun.spawnSync(["tar", ...args], { stdout: "pipe", stderr: "pipe" });
	if (!result.success) throw new Error(`Invalid update archive: ${result.stderr.toString()}`);
	return result.stdout.toString();
}

function verifyArchive(path: string, manifest: Manifest): void {
	const temporary = mkdtempSync(join(tmpdir(), "thinkrail-update-"));
	try {
		const tar = join(temporary, "app.tar");
		writeFileSync(tar, Bun.zstdDecompressSync(readFileSync(path)));
		const members = tarOutput(["-tf", tar]).trim().split(/\r?\n/);
		const entries = tarOutput(["-tvf", tar]).trim().split(/\r?\n/);
		if (entries.length !== members.length || entries.some((entry) => !/^[-d]/.test(entry)))
			throw new Error("Unsafe update archive member type");
		if (
			members.some(
				(member) =>
					!member.startsWith("oh-my-thinkrail/") ||
					member.includes("\\") ||
					member.includes(":") ||
					member.split("/").some((part) => part === ".." || part === "."),
			)
		)
			throw new Error("Unsafe update archive path");
		for (const required of [
			"Resources/version.json",
			"bin/bun.exe",
			"bin/launcher.exe",
			"bin/zig-zstd.exe",
		]) {
			const index = members.indexOf(`oh-my-thinkrail/${required}`);
			if (index < 0 || !entries[index]?.startsWith("-"))
				throw new Error(`Invalid update member type: ${required}`);
			if (members.filter((member) => member === `oh-my-thinkrail/${required}`).length !== 1)
				throw new Error(`Missing or duplicate update member: ${required}`);
		}
		const info = JSON.parse(
			tarOutput(["-xOf", tar, "oh-my-thinkrail/Resources/version.json"]),
		) as Record<string, unknown>;
		if (
			info.version !== manifest.version ||
			info.hash !== manifest.hash ||
			info.identifier !== manifest.identifier ||
			info.channel !== manifest.channel ||
			info.name !== "oh-my-thinkrail" ||
			(info.baseUrl !== "" &&
				info.baseUrl !== "https://github.com/caozisheng/oh-my-thinkrail/releases/latest/download")
		)
			throw new Error("Update archive identity mismatch");
	} finally {
		rmSync(temporary, { recursive: true, force: true });
	}
}

function asset(dir: string, artifact: string): Asset {
	return {
		artifact,
		sha256: createHash("sha256")
			.update(readFileSync(join(dir, artifact)))
			.digest("hex"),
	};
}

export function collectWindowsUpdate(
	metadata: Identity,
	artifacts: string,
	output: string,
): Asset[] {
	const manifest = readManifest(metadata, join(artifacts, MANIFEST), false);
	verifyArchive(join(artifacts, manifest.artifact.file), manifest);
	const file = `stable-win-x64-${manifest.hash}.tar.zst`;
	copyFileSync(join(artifacts, manifest.artifact.file), join(output, file));
	writeFileSync(
		join(output, MANIFEST),
		`${JSON.stringify({ ...manifest, commit: metadata.sha, artifact: { file } }, null, 2)}\n`,
	);
	return verifyWindowsUpdate(metadata, output);
}

export function verifyWindowsUpdate(metadata: Identity, dir: string): Asset[] {
	const manifest = readManifest(metadata, join(dir, MANIFEST), true);
	verifyArchive(join(dir, manifest.artifact.file), manifest);
	return [asset(dir, MANIFEST), asset(dir, manifest.artifact.file)];
}
