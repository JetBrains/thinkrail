import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { advertised, deliver, stage } from "../.github/scripts/release";

const targets = [
	["macos-arm64", "darwin-arm64", "dmg"],
	["macos-x64", "darwin-x64", "dmg"],
	["win-x64", "windows-x64", "zip"],
	["linux-x64", "linux-x64", "tar.gz"],
	["linux-arm64", "linux-arm64", "tar.gz"],
] as const;
const roots: string[] = [];
beforeEach(() => {
	spyOn(Bun, "sleep").mockResolvedValue(undefined);
});
afterEach(() => {
	mock.restore();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
function fixture(channel = "nightly", invalid = false) {
	const root = mkdtempSync(join(tmpdir(), "release-"));
	roots.push(root);
	const dir = join(root, "assets");
	mkdirSync(dir);
	const nightly = channel === "nightly";
	const version = nightly ? "1.2.3-nightly.10" : "1.2.3";
	for (const [target, alias, ext] of targets) {
		const [platform, arch] = target.split("-");
		const sdk = nightly ? "canary" : "stable";
		const prefix = `${sdk}-${target}`;
		const name = `${prefix}-ThinkRail${nightly ? "-canary" : ""}`;
		const suffix = ext === "dmg" ? ".app.tar.zst" : ".tar.zst";
		const archive = name + suffix;
		const manifest = `${prefix}-update.json`;
		const doc = {
			schemaVersion: 1,
			identifier: "ai.thinkrail.app",
			hash: "abc123",
			channel: sdk,
			platform,
			arch: invalid ? "wrong" : arch,
			version,
			artifact: { file: archive },
			extra: true,
		};
		const paths = [
			`thinkrail-${alias}${ext === "zip" ? ".exe" : ""}`,
			`thinkrail-desktop-${alias}.${ext}`,
			manifest,
			archive,
		].map((file) => {
			const path = join(root, file);
			writeFileSync(path, file === manifest ? JSON.stringify(doc) : file);
			return path;
		});
		const staged = join(root, target);
		stage(channel, version, staged, paths);
		cpSync(staged, dir, { recursive: true });
		const final = `${name}-${version}${suffix}`;
		expect(readFileSync(join(dir, final), "utf8")).toBe(archive);
		const cli = `thinkrail-${alias}${ext === "zip" ? ".exe" : ""}`;
		expect(new TextDecoder().decode(Bun.gunzipSync(readFileSync(join(dir, `${cli}.gz`))))).toBe(
			cli,
		);
		expect(JSON.parse(readFileSync(join(dir, manifest), "utf8"))).toEqual({
			...doc,
			artifact: { file: final },
		});
	}
	const remote = new Map<string, string>();
	const read = async (name: string) => (remote.has(name) ? new Response(remote.get(name)) : null);
	const product = {
		tagName: `v${version}`,
		isDraft: true,
		isPrerelease: nightly,
		assets: [] as { name: string; digest: string; size: number; state: string }[],
	};
	let created = false;
	const writes: string[] = [];
	const run = (...args: string[]) => {
		const [cmd, tag, ...files] = args;
		if (tag === "desktop-updates") {
			if (cmd === "view")
				return JSON.stringify({
					tagName: tag,
					isDraft: false,
					isImmutable: false,
					isPrerelease: true,
					assets: Array.from(remote, ([name, bytes]) => ({
						name,
						state: "uploaded",
						size: Buffer.byteLength(bytes),
						digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
					})),
				});
			const path = files[0];
			if (cmd !== "upload" || !path) throw new Error("unexpected feed command");
			const name = basename(path);
			expect(files.includes("--clobber")).toBe(name.endsWith(".json") && remote.has(name));
			writes.push(name);
			remote.set(name, readFileSync(path, "utf8"));
		} else {
			expect(tag).toBe(product.tagName);
			if (cmd === "view") return JSON.stringify(created ? product : null);
			writes.push(args.join(" "));
			if (cmd === "create") created = true;
			else if (cmd === "upload")
				for (const path of files)
					product.assets.push({
						name: basename(path),
						size: readFileSync(path).length,
						state: "uploaded",
						digest: `sha256:${sha(path)}`,
					});
			else if (cmd === "delete-asset")
				product.assets = product.assets.filter((a) => a.name !== files[0]);
			else if (cmd === "edit") product.isDraft = false;
			else throw new Error("unexpected release command");
		}
		return "";
	};
	const publish = async (cli = run, download = read) => {
		await deliver(channel, version, dir, undefined, download, cli);
		await deliver(
			channel,
			version,
			dir,
			{ previous: "v1.2.2", sha: "a".repeat(40) },
			download,
			cli,
		);
	};
	return {
		dir,
		run,
		publish,
		read,
		remote,
		product,
		writes,
		check: () => deliver(channel, version, dir, undefined, read, run),
	};
}

for (const channel of ["stable", "nightly"])
	test(`${channel}: stage five native sets, publish verified bytes once, then archives before manifests`, async () => {
		const f = fixture(channel);
		await f.check();
		expect(f.writes).toEqual([]);
		await f.publish();
		expect(f.product.assets).toHaveLength(26);
		const sums = readFileSync(join(f.dir, "SHA256SUMS"), "utf8").trim().split("\n");
		expect(sums).toHaveLength(25);
		for (const line of sums) {
			const [hash, name] = line.split("  ");
			expect(hash).toBe(sha(join(f.dir, String(name))));
		}
		expect(f.writes[0]).toContain("--draft --verify-tag --generate-notes");
		expect(f.writes[0]?.includes("--prerelease")).toBe(channel === "nightly");
		expect(f.writes[2]).toContain("--draft=false");
		expect(f.writes.slice(3, 8).every((n) => n.endsWith(".tar.zst"))).toBe(true);
		expect(f.writes.slice(8).every((n) => n.endsWith(".json"))).toBe(true);
		expect(f.remote.size).toBe(10);
		expect(await advertised(f.read)).toBe(f.product.tagName);
		f.writes.length = 0;
		await f.publish();
		expect(f.writes).toEqual([]);
	});

test("reject malformed staging, unexpected and missing downloads", async () => {
	expect(() => fixture("stable", true)).toThrow("arch");
	const f = fixture();
	const extra = join(f.dir, "extra");
	writeFileSync(extra, "");
	await expect(f.check()).rejects.toThrow("Unexpected");
	rmSync(extra);
	rmSync(join(f.dir, "thinkrail-darwin-x64"));
	await expect(f.check()).rejects.toThrow("Unexpected");
});

test("refuse downgrade, metadata conflict or immutable archive replacement before creating a release", async () => {
	const f = fixture();
	const name = "canary-macos-x64-update.json";
	const bytes = readFileSync(join(f.dir, name), "utf8");
	for (const text of [
		bytes.replaceAll("nightly.10", "nightly.11"),
		bytes.replace("abc123", "def"),
	]) {
		f.remote.set(name, text);
		await expect(f.publish()).rejects.toThrow("Stale or conflicting");
	}
	f.remote.set(name, bytes.replaceAll("nightly.10", "nightly.9"));
	await f.check();
	f.remote.set(JSON.parse(bytes).artifact.file, "changed");
	await expect(f.publish()).rejects.toThrow("Immutable");
	expect(f.writes).toEqual([]);
});

test("resume a partial draft, replace only starter assets and reject corrupt completed uploads", async () => {
	const f = fixture();
	await expect(
		f.publish((...args) => (args[0] === "upload" ? "" : f.run(...args))),
	).rejects.toThrow("Incomplete draft");
	f.product.assets.push({ name: "SHA256SUMS", digest: "", size: 0, state: "starter" });
	await f.publish();
	expect(f.writes[1]).toContain("delete-asset");
	expect(f.writes.filter((cmd) => cmd.startsWith("create"))).toHaveLength(1);
	for (const asset of f.product.assets) asset.digest = "wrong";
	await expect(f.publish()).rejects.toThrow("Conflicting asset");
});

test("feed recovery rechecks ambiguous uploads and repairs only missing manifests", async () => {
	const f = fixture();
	let lost = false;
	await f.publish((...args) => {
		const value = f.run(...args);
		if (!lost && f.remote.size === 1) {
			lost = true;
			throw new Error("connection dropped");
		}
		return value;
	});
	expect(f.writes).toHaveLength(13);
	f.writes.length = 0;
	const name = "canary-win-x64-update.json";
	f.remote.delete(name);
	await f.publish();
	expect(f.writes).toEqual([name]);
});

test("never update an immutable feed or expose manifests after archive upload failure", async () => {
	const f = fixture();
	await expect(
		f.publish((...args) =>
			args[0] === "view" && args[1] === "desktop-updates"
				? JSON.stringify({
						tagName: args[1],
						isDraft: false,
						isPrerelease: true,
						isImmutable: true,
					})
				: f.run(...args),
		),
	).rejects.toThrow("mutable");
	let uploads = 0;
	await expect(
		f.publish((...args) => {
			if (args[0] === "upload" && args[1] === "desktop-updates") {
				uploads++;
				throw new Error("offline");
			}
			return f.run(...args);
		}),
	).rejects.toThrow("offline");
	expect(uploads).toBe(3);
	expect(f.remote.size).toBe(0);
});

test("wait for public visibility instead of clobbering a freshly uploaded manifest", async () => {
	const f = fixture();
	let stale = 2;
	await f.publish(f.run, async (name) => {
		if (name.endsWith(".json") && f.remote.has(name) && stale > 0) {
			stale--;
			return new Response("previous");
		}
		return f.read(name);
	});
	expect(stale).toBe(0);
	expect(f.writes.filter((name) => name.endsWith(".json"))).toHaveLength(5);
});

test("recover only the empty starter by asset ID after a failed archive upload", async () => {
	const f = fixture();
	const apiUrl = "https://api.github.com/repos/thinkrail/thinkrail/releases/assets/123";
	let name = "",
		deletes = 0,
		size = 1;
	const run = (...args: string[]) => {
		if (args[0] === "api") {
			expect(args).toEqual(["api", apiUrl, "--method", "DELETE"]);
			deletes++;
			return "";
		}
		if (args[1] === "desktop-updates" && !deletes) {
			if (args[0] === "upload") {
				name = basename(args[2] ?? "");
				throw new Error("502");
			}
			if (name)
				return JSON.stringify({
					...JSON.parse(f.run(...args)),
					assets: [{ name, size, state: "starter", apiUrl }],
				});
		}
		return f.run(...args);
	};
	await expect(f.publish(run)).rejects.toThrow("Immutable");
	expect(deletes).toBe(0);
	size = 0;
	await f.publish(run);
	expect(deletes).toBe(1);
	expect(f.remote.size).toBe(10);
});

test("a successful or ambiguous manifest write never repeats on prolonged stale reads", async () => {
	for (const ambiguous of [false, true]) {
		const f = fixture();
		const name = "canary-macos-arm64-update.json";
		const old = readFileSync(join(f.dir, name), "utf8").replaceAll("nightly.10", "nightly.9");
		f.remote.set(name, old);
		const stale = async (key: string) => (key === name ? new Response(old) : f.read(key));
		await expect(
			f.publish((...args) => {
				const value = f.run(...args);
				if (
					ambiguous &&
					args[0] === "upload" &&
					args[1] === "desktop-updates" &&
					args[2]?.endsWith(name)
				)
					throw new Error("lost response");
				return value;
			}, stale),
		).rejects.toThrow("Public verification failed");
		await expect(f.publish(f.run, stale)).rejects.toThrow("Public verification failed");
		await f.publish();
		expect(f.writes.filter((n) => n === name)).toHaveLength(1);
	}
});

test("a retry cannot overwrite an intervening higher version", async () => {
	const f = fixture();
	const name = "canary-macos-arm64-update.json";
	const newer = readFileSync(join(f.dir, name), "utf8").replaceAll("nightly.10", "nightly.11");
	await expect(
		f.publish((...args) => {
			if (args[0] === "upload" && args[1] === "desktop-updates" && args[2]?.endsWith(name)) {
				f.remote.set(name, newer);
				throw new Error("lost response");
			}
			return f.run(...args);
		}),
	).rejects.toThrow("Stale or conflicting");
	expect(f.remote.get(name)).toBe(newer);
});

test("reject oversized and malformed UTF-8 before public writes", async () => {
	const f = fixture();
	const manifest = join(f.dir, "canary-win-x64-update.json");
	writeFileSync(manifest, " ".repeat(1048577));
	await expect(f.publish()).rejects.toThrow("too large");
	writeFileSync(manifest, Buffer.from([0xff]));
	await expect(f.publish()).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("invalid or unavailable public manifests cannot silently release a version", async () => {
	let reads = 0;
	await expect(
		advertised(async (name) => {
			if (name !== "stable-win-x64-update.json") return null;
			reads++;
			throw new Error("offline");
		}),
	).rejects.toThrow("offline");
	expect(reads).toBe(3);
	await expect(advertised(async () => new Response("{}"))).rejects.toThrow();
});
