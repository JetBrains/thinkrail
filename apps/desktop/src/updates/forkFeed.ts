import { CodedError } from "@thinkrail/shared/codedError";
import { FORK_UPDATE_BASE_URL, FORK_UPDATE_REPOSITORY } from "../../windowsUpdateConfig";
import { desktopError } from "../errorReporting";
import type { NativeUpdaterDependency, NativeUpdaterInfo } from "./controller";

export { FORK_UPDATE_BASE_URL } from "../../windowsUpdateConfig";

const FORK_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.([0-9a-f]{8})$/;
const COMMIT = /^[0-9a-f]{40}$/;
const HASH = /^[a-z0-9]{1,13}$/;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function record(raw: unknown): Record<string, unknown> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new CodedError("NATIVE_UPDATE_IDENTITY_INVALID", "Invalid fork update metadata");
	return raw as Record<string, unknown>;
}

export function validateForkOffer(
	raw: unknown,
	info: NativeUpdaterInfo & { hash: string },
	current: { version: string; commit: string },
): string {
	const manifest = record(raw);
	const version = FORK_VERSION.exec(info.version);
	const running = FORK_VERSION.exec(current.version);
	const commit = manifest.commit;
	if (
		!version ||
		!running ||
		!COMMIT.test(current.commit) ||
		running[4] !== current.commit.slice(0, 8) ||
		typeof commit !== "string" ||
		!COMMIT.test(commit) ||
		commit === current.commit ||
		version[4] !== commit.slice(0, 8) ||
		!HASH.test(info.hash) ||
		manifest.schemaVersion !== 1 ||
		manifest.identifier !== "ai.thinkrail.app" ||
		manifest.channel !== "stable" ||
		manifest.platform !== "win" ||
		manifest.arch !== "x64" ||
		manifest.version !== info.version ||
		manifest.hash !== info.hash ||
		record(manifest.artifact).file !== `stable-win-x64-${info.hash}.tar.zst`
	)
		throw new CodedError("NATIVE_UPDATE_IDENTITY_INVALID", "Fork update identity mismatch");
	for (let index = 1; index <= 3; index += 1) {
		const next = BigInt(version[index] ?? "0");
		const local = BigInt(running[index] ?? "0");
		if (next < local)
			throw new CodedError("NATIVE_UPDATE_ORDER_UNPROVEN", "Refusing a fork update downgrade");
		if (next > local) break;
	}
	return commit;
}

async function readDocument(url: string, fetcher: Fetch): Promise<unknown> {
	const response = await fetcher(url, {
		signal: AbortSignal.timeout(30_000),
		headers: { accept: "application/json" },
	});
	if (!response.ok)
		throw new CodedError(
			"NATIVE_UPDATE_REQUEST_FAILED",
			`Fork update request failed: HTTP ${response.status}`,
		);
	const reader = response.body?.getReader();
	if (!reader) throw new CodedError("NATIVE_UPDATE_REQUEST_FAILED", "Empty fork update response");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 1024 * 1024)
				throw new CodedError("NATIVE_UPDATE_REQUEST_FAILED", "Fork update response too large");
			chunks.push(value);
		}
	} finally {
		await reader.cancel();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return JSON.parse(new TextDecoder().decode(bytes));
}

export async function verifyForkAncestry(
	current: string,
	candidate: string,
	fetcher: Fetch = fetch,
): Promise<void> {
	if (!COMMIT.test(current) || !COMMIT.test(candidate))
		throw new CodedError("NATIVE_UPDATE_IDENTITY_INVALID", "Invalid fork update commit");
	const result = record(
		await readDocument(
			`https://api.github.com/repos/${FORK_UPDATE_REPOSITORY}/compare/${current}...${candidate}?per_page=1`,
			fetcher,
		),
	);
	if (
		result.status !== "ahead" ||
		typeof result.ahead_by !== "number" ||
		result.ahead_by <= 0 ||
		result.behind_by !== 0 ||
		record(result.merge_base_commit).sha !== current
	) {
		throw new CodedError(
			"NATIVE_UPDATE_ORDER_UNPROVEN",
			"Fork update is not a proven fast-forward",
		);
	}
}

export async function verifyForkOffer(
	info: NativeUpdaterInfo & { hash: string },
	current: { version: string; commit: string },
	fetcher: Fetch = fetch,
): Promise<void> {
	const manifest = await readDocument(
		`${FORK_UPDATE_BASE_URL}/stable-win-x64-update.json?${Date.now()}`,
		fetcher,
	);
	const candidate = validateForkOffer(manifest, info, current);
	await verifyForkAncestry(current.commit, candidate, fetcher);
}

export function createForkUpdaterPolicy(
	updater: NativeUpdaterDependency,
	current: { version: string; commit: string },
	verify = verifyForkOffer,
): {
	updater: NativeUpdaterDependency;
	isNewerVersion(currentVersion: string, candidate: string): boolean;
} {
	let verified: { version: string; hash: string; prepared: boolean } | null = null;
	let guardedTransfer = false;
	const safeInfo = (info: NativeUpdaterInfo): NativeUpdaterInfo => ({
		...info,
		updateReady:
			info.updateReady &&
			verified?.prepared === true &&
			info.version === verified.version &&
			info.hash === verified.hash,
	});
	return {
		isNewerVersion: (currentVersion, candidate) =>
			currentVersion === current.version && candidate === verified?.version,
		updater: {
			updateInfo: () => safeInfo(updater.updateInfo()),
			onStatusChange: (listener) =>
				updater.onStatusChange(
					listener
						? (entry) => {
								if (entry.status === "fetching-patch")
									throw new CodedError(
										"NATIVE_UPDATE_IDENTITY_INVALID",
										"Fork updates require a full archive",
									);
								if (entry.status === "downloading-full-bundle") {
									const prefix = verified
										? `${FORK_UPDATE_BASE_URL}/stable-win-x64-${verified.hash}.tar.zst?cache=`
										: "";
									const url = entry.details?.url ?? "";
									if (
										!prefix ||
										!url.startsWith(prefix) ||
										!/^[0-9a-f]{32}$/.test(url.slice(prefix.length))
									) {
										const error = new CodedError(
											"NATIVE_UPDATE_IDENTITY_INVALID",
											"Native archive URL differs from the verified fork offer",
										);
										desktopError("updates", "fork update archive rejected", error);
										throw error;
									}
									guardedTransfer = true;
								}
								if (entry.status === "download-complete" && verified) {
									if (!guardedTransfer && !verified.prepared)
										throw new CodedError(
											"NATIVE_UPDATE_IDENTITY_INVALID",
											"Cached fork archive has not been verified",
										);
									verified.prepared = true;
								}
								listener(entry);
							}
						: null,
				),
			checkForUpdate: async () => {
				const info = await updater.checkForUpdate();
				if (!info.error && info.updateAvailable) {
					if (!info.hash)
						throw new CodedError(
							"NATIVE_UPDATE_IDENTITY_INVALID",
							"Fork update has no native hash",
						);
					await verify({ ...info, hash: info.hash }, current);
					const prepared =
						verified?.version === info.version && verified.hash === info.hash && verified.prepared;
					verified = { version: info.version, hash: info.hash, prepared: prepared || false };
				}
				return safeInfo(info);
			},
			downloadUpdate: async () => {
				const info = updater.updateInfo();
				if (!verified || info.version !== verified.version || info.hash !== verified.hash) {
					throw new CodedError(
						"NATIVE_UPDATE_IDENTITY_INVALID",
						"Refusing an unverified fork download",
					);
				}
				guardedTransfer = false;
				await updater.downloadUpdate();
			},
		},
	};
}
