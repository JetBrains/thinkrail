import { expect, test } from "bun:test";
import type { NativeUpdaterStatusEntry } from "./controller";
import {
	createForkUpdaterPolicy,
	FORK_UPDATE_BASE_URL,
	validateForkOffer,
	verifyForkAncestry,
} from "./forkFeed";

const current = { version: "1.2.3.aaaaaaaa", commit: "a".repeat(40) };
const commit = "b".repeat(40);
const info = {
	version: "1.2.3.bbbbbbbb",
	hash: "123abc",
	updateAvailable: true,
	updateReady: false,
	error: "",
};
const manifest = {
	schemaVersion: 1,
	identifier: "ai.thinkrail.app",
	channel: "stable",
	platform: "win",
	arch: "x64",
	version: info.version,
	hash: info.hash,
	commit,
	artifact: { file: `stable-win-x64-${info.hash}.tar.zst` },
};

test("fork offer binds SDK identity, full commit and deterministic archive without semver SHA ordering", () => {
	expect(validateForkOffer(manifest, info, current)).toBe(commit);
	for (const patch of [
		{ identifier: "other" },
		{ channel: "canary" },
		{ platform: "linux" },
		{ arch: "arm64" },
		{ schemaVersion: 2 },
		{ version: "1.2.2.bbbbbbbb" },
		{ hash: "other" },
		{ commit: "c".repeat(40) },
		{ artifact: { file: "../evil.tar.zst" } },
		{ artifact: { file: "stable-win-x64-unrelated.tar.zst" } },
	])
		expect(() => validateForkOffer({ ...manifest, ...patch }, info, current)).toThrow();
	expect(() =>
		validateForkOffer(manifest, { ...info, version: "1.2.2.bbbbbbbb" }, current),
	).toThrow();
	expect(() => validateForkOffer(manifest, info, { ...current, commit: "" })).toThrow();
});

test("same identity and numeric-base downgrades never pass the install policy", () => {
	expect(() =>
		validateForkOffer(manifest, info, { ...current, version: "1.2.4.aaaaaaaa" }),
	).toThrow();
	expect(() => validateForkOffer(manifest, info, { version: info.version, commit })).toThrow();
	expect(validateForkOffer(manifest, info, { ...current, version: "1.2.2.aaaaaaaa" })).toBe(commit);
});

test("only full-commit fast-forward ancestry proves fork build ordering", async () => {
	const urls: string[] = [];
	const fetcher = async (url: string) => {
		urls.push(url);
		return Response.json({
			status: "ahead",
			ahead_by: 2,
			behind_by: 0,
			merge_base_commit: { sha: current.commit },
		});
	};
	await verifyForkAncestry(current.commit, commit, fetcher);
	expect(urls).toEqual([
		`https://api.github.com/repos/caozisheng/oh-my-thinkrail/compare/${current.commit}...${commit}?per_page=1`,
	]);
	expect(FORK_UPDATE_BASE_URL).toBe(
		"https://github.com/caozisheng/oh-my-thinkrail/releases/latest/download",
	);
	for (const patch of [
		{ status: "behind" },
		{ status: "diverged" },
		{ ahead_by: 0 },
		{ behind_by: 1 },
		{ merge_base_commit: { sha: commit } },
	]) {
		await expect(
			verifyForkAncestry(current.commit, commit, async () =>
				Response.json({
					status: "ahead",
					ahead_by: 2,
					behind_by: 0,
					merge_base_commit: { sha: current.commit },
					...patch,
				}),
			),
		).rejects.toThrow();
	}
	await expect(
		verifyForkAncestry(current.commit, commit, async () => new Response("", { status: 403 })),
	).rejects.toMatchObject({ code: "NATIVE_UPDATE_REQUEST_FAILED" });
});

test("SDK offers require policy verification before downloading and retain prepared eligibility after a failed check", async () => {
	let nativeInfo = { ...info };
	let downloads = 0;
	let rejectCheck = false;
	const policy = createForkUpdaterPolicy(
		{
			updateInfo: () => nativeInfo,
			onStatusChange: () => {},
			checkForUpdate: async () => nativeInfo,
			downloadUpdate: async () => {
				downloads += 1;
			},
		},
		current,
		async () => {
			if (rejectCheck) throw new Error("feed changed");
		},
	);
	await expect(policy.updater.downloadUpdate()).rejects.toThrow();
	expect(policy.isNewerVersion(current.version, info.version)).toBe(false);
	await policy.updater.checkForUpdate();
	expect(policy.isNewerVersion(current.version, info.version)).toBe(true);
	await policy.updater.downloadUpdate();
	expect(downloads).toBe(1);
	rejectCheck = true;
	await expect(policy.updater.checkForUpdate()).rejects.toThrow("feed changed");
	expect(policy.isNewerVersion(current.version, info.version)).toBe(true);
	nativeInfo = { ...nativeInfo, hash: "different" };
	await expect(policy.updater.downloadUpdate()).rejects.toThrow();
	expect(downloads).toBe(1);
});

test("cached readiness and the SDK's retained archive are bound before reaching the controller", async () => {
	let listener: ((entry: NativeUpdaterStatusEntry) => void) | null = null;
	const nativeInfo = { ...info, updateReady: true };
	let completions = 0;
	const policy = createForkUpdaterPolicy(
		{
			updateInfo: () => nativeInfo,
			checkForUpdate: async () => nativeInfo,
			onStatusChange: (next) => {
				listener = next;
			},
			downloadUpdate: async () => {},
		},
		current,
		async () => {},
	);
	policy.updater.onStatusChange((entry) => {
		if (entry.status === "download-complete") completions += 1;
	});
	expect((await policy.updater.checkForUpdate()).updateReady).toBe(false);
	const emit = (entry: NativeUpdaterStatusEntry) => listener?.(entry);
	expect(() => emit({ status: "download-complete", message: "cached" })).toThrow();
	expect(completions).toBe(0);
	expect(() =>
		emit({
			status: "fetching-patch",
			message: "patch",
			details: { url: `${FORK_UPDATE_BASE_URL}/patch` },
		}),
	).toThrow();
	expect(() =>
		emit({
			status: "downloading-full-bundle",
			message: "wrong file",
			details: {
				url: `${FORK_UPDATE_BASE_URL}/stable-win-x64-other.tar.zst?cache=${"a".repeat(32)}`,
			},
		}),
	).toThrow();
	emit({
		status: "downloading-full-bundle",
		message: "full",
		details: {
			url: `${FORK_UPDATE_BASE_URL}/stable-win-x64-${info.hash}.tar.zst?cache=${"a".repeat(32)}`,
		},
	});
	emit({ status: "download-complete", message: "prepared" });
	expect(completions).toBe(1);
	expect(policy.updater.updateInfo().updateReady).toBe(true);
});
