import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseMetadata } from "./windows-release";
import { collectWindowsUpdate, verifyWindowsUpdate } from "./windows-updater";

const metadata = releaseMetadata(
	{ tag_name: "v1.2.3", draft: false, prerelease: false },
	"abcdef01".repeat(5),
	"a".repeat(40),
);

test("collects native updater bytes and refuses mutated manifest, archive or internal identity", () => {
	const root = mkdtempSync(join(tmpdir(), "fork-updater-"));
	try {
		const artifacts = join(root, "raw");
		const output = join(root, "release");
		const bundle = join(root, "oh-my-thinkrail");
		mkdirSync(join(bundle, "Resources"), { recursive: true });
		mkdirSync(join(bundle, "bin"));
		mkdirSync(artifacts);
		mkdirSync(output);
		const local = {
			identifier: "ai.thinkrail.app",
			channel: "stable",
			version: metadata.version,
			hash: "abc123",
			name: "oh-my-thinkrail",
			baseUrl: "",
		};
		writeFileSync(join(bundle, "Resources", "version.json"), JSON.stringify(local));
		for (const file of ["bun.exe", "launcher.exe", "zig-zstd.exe"])
			writeFileSync(join(bundle, "bin", file), "fixture");
		const tar = join(root, "app.tar");
		const result = Bun.spawnSync(["tar", "-cf", tar, "-C", root, "oh-my-thinkrail"]);
		expect(result.exitCode).toBe(0);
		const archive = join(artifacts, "stable-win-x64-oh-my-thinkrail.tar.zst");
		writeFileSync(archive, Bun.zstdCompressSync(readFileSync(tar)));
		const manifest = {
			schemaVersion: 1,
			identifier: local.identifier,
			channel: "stable",
			platform: "win",
			arch: "x64",
			version: local.version,
			hash: local.hash,
			artifact: { file: "stable-win-x64-oh-my-thinkrail.tar.zst" },
		};
		writeFileSync(join(artifacts, "stable-win-x64-update.json"), JSON.stringify(manifest));
		const records = collectWindowsUpdate(metadata, artifacts, output);
		expect(records.map((record) => record.artifact)).toEqual([
			"stable-win-x64-update.json",
			"stable-win-x64-abc123.tar.zst",
		]);
		expect(verifyWindowsUpdate(metadata, output)).toEqual(records);
		const published = join(output, "stable-win-x64-update.json");
		const bytes = readFileSync(published);
		expect(JSON.parse(bytes.toString())).toMatchObject({
			commit: metadata.sha,
			artifact: { file: "stable-win-x64-abc123.tar.zst" },
		});
		for (const patch of [
			{ commit: "b".repeat(40) },
			{ channel: "canary" },
			{ version: "1.2.3.deadbeef" },
			{ artifact: { file: "../escape.tar.zst" } },
		]) {
			writeFileSync(published, JSON.stringify({ ...JSON.parse(bytes.toString()), ...patch }));
			expect(() => verifyWindowsUpdate(metadata, output)).toThrow();
		}
		writeFileSync(published, bytes);
		const originalTar = readFileSync(tar);
		const entry = originalTar.indexOf(Buffer.from("oh-my-thinkrail/bin/bun.exe"));
		expect(entry).toBeGreaterThanOrEqual(0);
		expect(entry % 512).toBe(0);
		const linked = Buffer.concat([
			originalTar.subarray(0, entry + 512),
			originalTar.subarray(entry + 1024),
		]);
		linked.write("00000000000\0", entry + 124, "ascii");
		linked[entry + 156] = "2".charCodeAt(0);
		linked.write("../../outside.exe", entry + 157, "ascii");
		linked.fill(32, entry + 148, entry + 156);
		const checksum = linked.subarray(entry, entry + 512).reduce((sum, byte) => sum + byte, 0);
		linked.write(`${checksum.toString(8).padStart(6, "0")}\0 `, entry + 148, "ascii");
		writeFileSync(join(output, "stable-win-x64-abc123.tar.zst"), Bun.zstdCompressSync(linked));
		expect(() => verifyWindowsUpdate(metadata, output)).toThrow(
			"Unsafe update archive member type",
		);
		writeFileSync(join(output, "stable-win-x64-abc123.tar.zst"), "corrupt");
		expect(() => verifyWindowsUpdate(metadata, output)).toThrow();
		writeFileSync(archive, Bun.zstdCompressSync(readFileSync(tar)));
		writeFileSync(
			join(bundle, "Resources", "version.json"),
			JSON.stringify({ ...local, version: "old" }),
		);
		Bun.spawnSync(["tar", "-cf", tar, "-C", root, "oh-my-thinkrail"]);
		writeFileSync(archive, Bun.zstdCompressSync(readFileSync(tar)));
		expect(() => collectWindowsUpdate(metadata, artifacts, output)).toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
