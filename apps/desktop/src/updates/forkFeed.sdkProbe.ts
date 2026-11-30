import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import desktopManifest from "../../package.json";
import { createForkUpdaterPolicy, FORK_UPDATE_BASE_URL } from "./forkFeed";

if (process.platform !== "win32" || process.arch !== "x64")
	throw new Error("This probe requires Windows x64");

const sdk = resolve(import.meta.dir, "../../.hutch/devkit/api/sdks/main/core");
const temporary = mkdtempSync(join(tmpdir(), "issue83-sdk-"));
const previous = process.cwd();
const executable = process.execPath;
const originalFetch = globalThis.fetch;
const current = { version: "1.2.3.aaaaaaaa", commit: "a".repeat(40) };
const manifest = {
	schemaVersion: 1,
	identifier: "ai.thinkrail.app",
	channel: "stable",
	platform: "win",
	arch: "x64",
	version: "1.2.3.bbbbbbbb",
	hash: "abc123",
	commit: "b".repeat(40),
	artifact: { file: "stable-win-x64-wrong.tar.zst" },
};
mkdirSync(join(temporary, "app", "bin"), { recursive: true });
mkdirSync(join(temporary, "app", "Resources"));
writeFileSync(
	join(temporary, "app", "Resources", "version.json"),
	JSON.stringify({
		identifier: manifest.identifier,
		channel: "stable",
		name: "oh-my-thinkrail",
		version: current.version,
		hash: "old123",
		baseUrl: FORK_UPDATE_BASE_URL,
	}),
);
process.env.LOCALAPPDATA = join(temporary, "data");
process.env.XDG_DATA_HOME = join(temporary, "data");
mock.module(join(sdk, "Utils.ts"), () => ({
	cancelQuitApproval() {},
	quitAfterApproval() {},
	requestQuitApproval: () => false,
}));
process.chdir(join(temporary, "app", "bin"));
try {
	const { Updater } = await import(pathToFileURL(join(sdk, "Updater.ts")).href);
	process.execPath = join(
		temporary,
		"data",
		"ai.thinkrail.app",
		"stable",
		"oh-my-thinkrail",
		"bin",
		"bun.exe",
	);
	let reads = 0;
	let archiveRequests = 0;
	globalThis.fetch = Object.assign(
		async (input: Parameters<typeof fetch>[0]) => {
			const url = String(input);
			if (url.includes("/compare/"))
				return Response.json({
					status: "ahead",
					ahead_by: 1,
					behind_by: 0,
					merge_base_commit: { sha: current.commit },
				});
			if (url.includes("-update.json")) {
				reads += 1;
				return Response.json(
					reads % 2 === 1
						? manifest
						: { ...manifest, artifact: { file: "stable-win-x64-abc123.tar.zst" } },
				);
			}
			archiveRequests += 1;
			throw new Error("An unverified archive reached fetch");
		},
		{ preconnect: originalFetch.preconnect },
	);
	const policy = createForkUpdaterPolicy(Updater, current);
	const statuses: string[] = [];
	policy.updater.onStatusChange((entry) => statuses.push(entry.status));
	await policy.updater.checkForUpdate();
	await policy.updater.downloadUpdate();
	if (
		archiveRequests !== 0 ||
		policy.updater.updateInfo().updateReady ||
		!Updater.updateInfo().error.includes("Native archive URL differs")
	)
		throw new Error("SDK archive guard failed");
	const extraction = join(await Updater.appDataFolder(), "self-extraction");
	mkdirSync(extraction, { recursive: true });
	writeFileSync(join(extraction, "abc123.tar"), "fixture prepared archive");
	writeFileSync(join(extraction, "old123.tar"), "fixture local patch source");
	writeFileSync(
		join(extraction, ".electrobun-prepared-update.json"),
		JSON.stringify({
			schema_version: 1,
			identifier: manifest.identifier,
			channel: "stable",
			platform: "win",
			arch: "x64",
			version: manifest.version,
			hash: manifest.hash,
			retained_tar_path: resolve(extraction, "abc123.tar"),
			artifact_file: manifest.artifact.file,
		}),
	);
	const info = await policy.updater.checkForUpdate();
	if (!Updater.updateInfo().updateReady || info.updateReady)
		throw new Error("SDK cached readiness leaked");
	await policy.updater.downloadUpdate();
	if (
		archiveRequests !== 0 ||
		policy.updater.updateInfo().updateReady ||
		!Updater.updateInfo().error.includes("Native archive URL differs")
	)
		throw new Error("SDK cached preparation bypassed guard");
	if (!statuses.includes("patch-failed"))
		throw new Error("SDK patch veto did not fall back to full download");
	console.log(
		JSON.stringify({
			sdk: desktopManifest.devDependencies.electrobun,
			archiveRequests,
			blockedWrongArchive: true,
			blockedCachedReady: true,
			statuses,
		}),
	);
} finally {
	process.chdir(previous);
	process.execPath = executable;
	globalThis.fetch = originalFetch;
	rmSync(temporary, { recursive: true, force: true });
}
