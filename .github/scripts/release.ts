import assert from "node:assert/strict";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const repo = "thinkrail/thinkrail";
const feed = "desktop-updates";
const targets = ["macos-arm64", "macos-x64", "win-x64", "linux-x64", "linux-arm64"];
const part = "(?:0|[1-9][0-9]*)";
const base = [part, part, part].join("\\.");
const stable = new RegExp(`^${base}$`);
const nightly = new RegExp(`^${base}-nightly\\.${part}$`);

function inventory(channel: string) {
	assert(channel === "nightly" || channel === "stable", `Unexpected channel: ${channel}`);
	const sdk = channel === "nightly" ? "canary" : "stable";
	return targets.map((target) => {
		const [platform, arch] = target.split("-");
		const mac = platform === "macos";
		const windows = platform === "win";
		const alias = `${mac ? "darwin" : windows ? "windows" : "linux"}-${arch}`;
		const prefix = `${sdk}-${target}`;
		const app = sdk === "canary" ? "ThinkRail-canary" : "ThinkRail";
		const archive = (version = "") =>
			`${prefix}-${app}${version && `-${version}`}${mac ? ".app" : ""}.tar.zst`;
		const cli = `thinkrail-${alias}${windows ? ".exe" : ""}`;
		return {
			cli,
			cliGzip: `${cli}.gz`,
			installer: `thinkrail-desktop-${alias}.${mac ? "dmg" : windows ? "zip" : "tar.gz"}`,
			manifest: `${prefix}-update.json`,
			archive,
			fields: { schemaVersion: 1, channel: sdk, platform, arch },
		};
	});
}
type Target = ReturnType<typeof inventory>[number];

function parse(text: string, target: Target, version?: string, raw = false) {
	const doc = JSON.parse(text);
	for (const [key, value] of Object.entries(target.fields))
		assert.equal(doc[key], value, `${target.manifest}: invalid ${key}`);
	assert(
		typeof doc.version === "string" &&
			(doc.channel === "stable" ? stable : nightly).test(doc.version),
		"Invalid version",
	);
	if (version !== undefined) assert.equal(doc.version, version);
	assert(
		typeof doc.identifier === "string" &&
			doc.identifier &&
			typeof doc.hash === "string" &&
			/^[a-z0-9]{1,13}$/.test(doc.hash),
		"Invalid update identity",
	);
	assert.equal(doc.artifact?.file, target.archive(raw ? "" : doc.version));
	return doc as { version: string; artifact: { file: string } };
}

const maxManifest = 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
function localManifest(path: string) {
	assert(lstatSync(path).size <= maxManifest, `Manifest too large: ${path}`);
	return utf8.decode(readFileSync(path));
}

function regular(path: string) {
	assert(lstatSync(path).isFile(), `Expected regular file: ${path}`);
	return path;
}

export function stage(channel: string, version: string, dir: string, paths: string[]) {
	const [cli, installer, manifest, archive] = paths.map(regular);
	assert(cli && installer && manifest && archive && paths.length === 4);
	const t = inventory(channel).find((t) => t.manifest === basename(manifest));
	assert(
		t &&
			basename(cli) === t.cli &&
			basename(installer) === t.installer &&
			basename(archive) === t.archive(),
		"Unexpected target files",
	);
	const doc = parse(localManifest(manifest), t, version, true);
	doc.artifact.file = t.archive(version);
	mkdirSync(dir);
	copyFileSync(cli, join(dir, t.cli));
	writeFileSync(join(dir, t.cliGzip), Bun.gzipSync(readFileSync(cli), { level: 9 }));
	copyFileSync(installer, join(dir, t.installer));
	copyFileSync(archive, join(dir, doc.artifact.file));
	writeFileSync(join(dir, t.manifest), `${JSON.stringify(doc, null, 2)}\n`);
}

async function digest(response: Response) {
	const hash = new Bun.CryptoHasher("sha256");
	if (response.body) for await (const bytes of response.body) hash.update(bytes);
	return hash.digest("hex");
}

async function retry<T>(action: () => Promise<T>, attempts = 3) {
	for (let attempt = 0; ; attempt++) {
		try {
			return await action();
		} catch (error) {
			if (attempt + 1 === attempts) throw error;
			await Bun.sleep(500 * 2 ** attempt);
		}
	}
}

async function download(name: string) {
	const response = await fetch(
		`https://github.com/${repo}/releases/download/${feed}/${name}?verify=${Date.now()}`,
		{ signal: AbortSignal.timeout(120000), headers: { "Cache-Control": "no-cache" } },
	);
	if (response.status === 404) return null;
	assert(response.ok, `${name}: HTTP ${response.status}`);
	return response;
}

async function current(t: Target, read: typeof download) {
	return retry(async () => {
		const response = await read(t.manifest);
		if (!response) return undefined;
		const chunks: Uint8Array[] = [];
		let size = 0;
		assert(response.body);
		for await (const chunk of response.body) {
			size += chunk.byteLength;
			assert(size <= maxManifest, `Manifest too large: ${t.manifest}`);
			chunks.push(chunk);
		}
		return utf8.decode(Buffer.concat(chunks));
	});
}

export async function advertised(read = download) {
	const tags = await Promise.all(
		["nightly", "stable"].flatMap((channel) =>
			inventory(channel).map(async (t) => {
				const text = await current(t, read);
				return text === undefined ? null : `v${parse(text, t).version}`;
			}),
		),
	);
	return [...new Set(tags.filter(Boolean))].join(" ");
}

function gh(...args: string[]) {
	const result = Bun.spawnSync(
		args[0] === "api" ? ["gh", ...args] : ["gh", "release", ...args, "--repo", repo],
	);
	const message = result.stderr.toString().trim();
	if (!result.success && args[0] === "view" && message === "release not found") return "null";
	if (!result.success) throw new Error(message || `gh release ${args[0]} failed`);
	return result.stdout.toString();
}

type Asset = { name: string; size: number; digest: string; state: string; apiUrl: string };
type Release = {
	tagName: string;
	isDraft: boolean;
	isPrerelease: boolean;
	isImmutable: boolean;
	assets: Asset[];
};
function view(run: typeof gh, tag: string, prerelease: boolean) {
	const info: Release | null = JSON.parse(
		run("view", tag, "--json", "tagName,isDraft,isPrerelease,isImmutable,assets"),
	);
	if (info)
		assert(
			info.tagName === tag && info.isPrerelease === prerelease && typeof info.isDraft === "boolean",
			`Unexpected release for ${tag}`,
		);
	return info;
}

function product(
	dir: string,
	tag: string,
	previous: string,
	pre: boolean,
	files: Map<string, string>,
	run: typeof gh,
) {
	const get = () => view(run, tag, pre);
	let release = get();
	if (!release) {
		run(
			"create",
			tag,
			"--draft",
			"--verify-tag",
			"--generate-notes",
			"--title",
			pre ? `Nightly ${tag.slice(1)}` : tag,
			...(pre ? ["--prerelease"] : []),
			...(previous ? ["--notes-start-tag", previous] : []),
		);
		release = get();
		assert(release?.isDraft, `Expected draft ${tag}`);
	}
	function missing(info: Release) {
		const pending = new Set(files.keys());
		for (const { name, size, digest, state } of info.assets) {
			assert(pending.has(name), `Unexpected asset: ${name}`);
			if (info.isDraft && state === "starter") continue;
			assert(
				state === "uploaded" &&
					size === Bun.file(join(dir, name)).size &&
					digest === `sha256:${files.get(name)}`,
				`Conflicting asset: ${name}`,
			);
			pending.delete(name);
		}
		return [...pending].map((name) => join(dir, name));
	}
	if (release.isDraft) {
		const paths = missing(release);
		for (const asset of release.assets)
			if (asset.state === "starter") run("delete-asset", tag, asset.name, "--yes");
		if (paths.length) run("upload", tag, ...paths);
		const ready = get();
		assert(ready?.isDraft && !missing(ready).length, `Incomplete draft: ${tag}`);
		run("edit", tag, "--draft=false");
		release = get();
	}
	assert(release && !release.isDraft && !missing(release).length, `Incomplete release: ${tag}`);
}

export async function deliver(
	channel: string,
	version: string,
	dir: string,
	publish?: { previous: string; sha: string },
	read = download,
	run = gh,
) {
	const platforms = inventory(channel);
	const names = platforms
		.flatMap((t) => [t.cli, t.cliGzip, t.installer, t.manifest, t.archive(version)])
		.sort();
	assert(lstatSync(dir).isDirectory());
	const sums = join(dir, "SHA256SUMS");
	const entries = readdirSync(dir);
	if (entries.includes("SHA256SUMS")) regular(sums);
	assert.deepEqual(
		entries.filter((name) => name !== "SHA256SUMS").sort(),
		names,
		"Unexpected release assets",
	);
	const local = (name: string) => new Response(Bun.file(join(dir, name)));
	for (const name of names) regular(join(dir, name));
	async function checkManifest(t: Target) {
		const candidate = parse(localManifest(join(dir, t.manifest)), t, version);
		const text = await current(t, read);
		if (text === undefined) return;
		const active = parse(text, t);
		assert(
			Bun.semver.order(version, active.version) > 0 || isDeepStrictEqual(active, candidate),
			`Stale or conflicting update: ${t.manifest}`,
		);
		return text;
	}
	for (const t of platforms) {
		await checkManifest(t);
		if (!publish) {
			const name = t.archive(version);
			const remote = await read(name);
			if (remote)
				assert.equal(
					await digest(remote),
					await digest(local(name)),
					`Immutable archive conflict: ${name}`,
				);
		}
	}
	if (!publish) return;
	const files = new Map<string, string>();
	for (const name of names) files.set(name, await digest(local(name)));
	writeFileSync(sums, Array.from(files, ([name, hash]) => `${hash}  ${name}\n`).join(""));
	files.set("SHA256SUMS", await digest(new Response(Bun.file(sums))));
	product(dir, `v${version}`, publish.previous, channel === "nightly", files, run);
	if (!view(run, feed, true))
		run(
			"create",
			feed,
			"--target",
			publish.sha,
			"--title",
			"Desktop updates",
			"--notes",
			"Electrobun desktop update feeds.",
			"--prerelease",
			"--latest=false",
		);
	async function ensure(name: string, target?: Target) {
		const expected = files.get(name);
		await retry(async () => {
			const info = view(run, feed, true);
			assert(
				info && !info.isDraft && info.isImmutable === false,
				"Expected a mutable desktop-updates prerelease",
			);
			const asset = info.assets.find((a) => a.name === name);
			if (asset?.state === "uploaded" && asset.digest === `sha256:${expected}`) return;
			const previous = target && (await checkManifest(target));
			if (asset?.state === "starter" && asset.size === 0) {
				const prefix = `https://api.github.com/repos/${repo}/releases/assets/`;
				assert(asset.apiUrl.startsWith(prefix) && /^\d+$/.test(asset.apiUrl.slice(prefix.length)));
				run("api", asset.apiUrl, "--method", "DELETE");
			} else if (asset) {
				assert(target, `Immutable archive conflict: ${name}`);
				assert(
					asset.state === "uploaded" &&
						previous !== undefined &&
						asset.digest === `sha256:${await digest(new Response(previous))}`,
					`Unconfirmed current manifest: ${name}`,
				);
			}
			run(
				"upload",
				feed,
				join(dir, name),
				...(target && asset?.state === "uploaded" ? ["--clobber"] : []),
			);
		});
		await retry(async () => {
			const after = await read(name);
			assert(after && (await digest(after)) === expected, `Public verification failed: ${name}`);
		}, 4);
	}
	for (const t of platforms) await ensure(t.archive(version));
	for (const t of platforms) await checkManifest(t);
	for (const t of platforms) await ensure(t.manifest, t);
}

if (import.meta.main) {
	const [action, channel, version, dir, ...args] = Bun.argv.slice(2);
	if (action === "advertised") console.log(await advertised());
	else {
		assert(channel && version && dir);
		if (action === "stage") stage(channel, version, dir, args);
		else if (action === "check") await deliver(channel, version, dir);
		else {
			const [previous, sha] = args;
			assert(action === "publish" && previous !== undefined && sha && /^[a-f0-9]{40}$/.test(sha));
			await deliver(channel, version, dir, { previous, sha });
		}
	}
}
