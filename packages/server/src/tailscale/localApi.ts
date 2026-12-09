import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Logger, logger } from "../log";

const LOCAL_API_TIMEOUT_MS = 2_000;
export const LOCAL_API_WARN_INTERVAL_MS = 10 * 60_000;

const UNIX_SOCKET = "/var/run/tailscale/tailscaled.sock";
const MACSYS_DIR = "/Library/Tailscale";
const GROUP_CONTAINER_SUFFIX = ".io.tailscale.ipn.macos";
const PROOF_PREFIX = "sameuserproof-";
const LOCAL_API_HOST = "local-tailscaled.sock";

export type LocalApiEndpoint =
	| { kind: "unix"; socketPath: string }
	| { kind: "tcp"; port: number; token: string };

export interface LocalApiOptions {
	platform?: NodeJS.Platform;
	home?: string;
	socketPath?: string;
	macsysDir?: string;
	timeoutMs?: number;
	now?: () => number;
	log?: Pick<Logger, "warn">;
}

export interface TailscaleStatus {
	selfDnsName: string;
	tailnet: string;
	magicDnsSuffix: string;
	backendState: string;
}

export interface TailscaleWhois {
	loginName: string;
	displayName: string;
	profilePicUrl?: string;
	nodeName: string;
	nodeId: string;
	tailscaleIps: string[];
}

export interface LocalApi {
	status(): Promise<TailscaleStatus | null>;
	whois(remoteAddr: string): Promise<TailscaleWhois | null>;
}

type Answer = { body: unknown } | "not-found" | null;

function parsePort(text: string): number | null {
	if (!/^\d{1,5}$/.test(text)) return null;
	const port = Number(text);
	return port > 0 && port < 65_536 ? port : null;
}

function readPortLink(path: string): string {
	try {
		return readlinkSync(path);
	} catch {
		return readFileSync(path, "utf8");
	}
}

function macsysProof(dir: string): LocalApiEndpoint | null {
	try {
		const portText = readPortLink(join(dir, "ipnport")).trim();
		const port = parsePort(portText);
		if (port === null) return null;
		const token = readFileSync(join(dir, `${PROOF_PREFIX}${portText}`), "utf8").trim();
		return token ? { kind: "tcp", port, token } : null;
	} catch {
		return null;
	}
}

function appStoreProof(home: string): LocalApiEndpoint | null {
	const containers = join(home, "Library", "Group Containers");
	let best: { endpoint: LocalApiEndpoint; mtimeMs: number } | null = null;
	try {
		for (const container of readdirSync(containers)) {
			if (!container.endsWith(GROUP_CONTAINER_SUFFIX)) continue;
			const dir = join(containers, container);
			for (const name of readdirSync(dir)) {
				if (!name.startsWith(PROOF_PREFIX)) continue;
				const rest = name.slice(PROOF_PREFIX.length);
				const dash = rest.indexOf("-");
				const port = dash > 0 ? parsePort(rest.slice(0, dash)) : null;
				const token = rest.slice(dash + 1);
				if (port === null || !token) continue;
				const { mtimeMs } = statSync(join(dir, name));
				if (!best || mtimeMs > best.mtimeMs)
					best = { endpoint: { kind: "tcp", port, token }, mtimeMs };
			}
		}
	} catch {}
	return best?.endpoint ?? null;
}

/** Where this machine's tailscaled answers LocalAPI, or null when it does not run here. */
export function discoverLocalApi(options: LocalApiOptions = {}): LocalApiEndpoint | null {
	const platform = options.platform ?? process.platform;
	if (platform === "win32") return null;
	if (platform === "darwin") {
		const proof =
			macsysProof(options.macsysDir ?? MACSYS_DIR) ?? appStoreProof(options.home ?? homedir());
		if (proof || options.socketPath === undefined) return proof;
	}
	const socketPath = options.socketPath ?? UNIX_SOCKET;
	return existsSync(socketPath) ? { kind: "unix", socketPath } : null;
}

function requestFor(
	endpoint: LocalApiEndpoint,
	path: string,
	signal: AbortSignal,
): [string, BunFetchRequestInit] {
	const headers: Record<string, string> = { "Sec-Tailscale": "localapi", Host: LOCAL_API_HOST };
	if (endpoint.kind === "unix") {
		return [`http://${LOCAL_API_HOST}${path}`, { unix: endpoint.socketPath, headers, signal }];
	}
	headers.Authorization = `Basic ${btoa(`:${endpoint.token}`)}`;
	return [`http://127.0.0.1:${endpoint.port}${path}`, { headers, signal }];
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function withoutTrailingDot(name: string): string {
	return name.endsWith(".") ? name.slice(0, -1) : name;
}

function parseStatus(body: unknown): TailscaleStatus | null {
	const root = record(body);
	const backendState = text(root?.BackendState);
	if (!root || !backendState) return null;
	const tailnet = record(root.CurrentTailnet);
	return {
		selfDnsName: withoutTrailingDot(text(record(root.Self)?.DNSName)),
		tailnet: text(tailnet?.Name),
		magicDnsSuffix: text(root.MagicDNSSuffix) || text(tailnet?.MagicDNSSuffix),
		backendState,
	};
}

function parseWhois(body: unknown): TailscaleWhois | "tagged" | null {
	const root = record(body);
	const node = record(root?.Node);
	const profile = record(root?.UserProfile);
	const loginName = text(profile?.LoginName);
	if (!node || !loginName) return null;
	if (Array.isArray(node.Tags) && node.Tags.length > 0) return "tagged";
	const addresses = Array.isArray(node.Addresses) ? node.Addresses : [];
	const profilePicUrl = text(profile?.ProfilePicURL);
	return {
		loginName,
		displayName: text(profile?.DisplayName) || loginName,
		...(profilePicUrl ? { profilePicUrl } : {}),
		nodeName: withoutTrailingDot(text(node.Name)),
		nodeId: text(node.StableID),
		tailscaleIps: addresses
			.filter((address): address is string => typeof address === "string")
			.map((address) => address.replace(/\/\d+$/, "")),
	};
}

/** A LocalAPI client that answers null for anything it cannot get; it never throws. */
export function createLocalApi(options: LocalApiOptions = {}): LocalApi {
	const timeoutMs = options.timeoutMs ?? LOCAL_API_TIMEOUT_MS;
	const now = options.now ?? Date.now;
	const log = options.log ?? logger("tailscale");
	let lastWarnAt = Number.NEGATIVE_INFINITY;
	let endpoint: LocalApiEndpoint | null = null;

	const warn = (message: string): null => {
		const at = now();
		if (at - lastWarnAt >= LOCAL_API_WARN_INTERVAL_MS) {
			lastWarnAt = at;
			log.warn(message);
		}
		return null;
	};

	async function get(path: string, op: string): Promise<Answer> {
		endpoint ??= discoverLocalApi(options);
		if (!endpoint) return null;
		const [url, init] = requestFor(endpoint, path, AbortSignal.timeout(timeoutMs));
		try {
			const response = await fetch(url, init);
			if (response.ok) return { body: await response.json() };
			await response.body?.cancel();
			if (response.status === 404) return "not-found";
			endpoint = null;
			return warn(`LocalAPI ${op} answered HTTP ${response.status}`);
		} catch (error) {
			endpoint = null;
			const timedOut = error instanceof Error && error.name === "TimeoutError";
			return warn(`LocalAPI ${op} ${timedOut ? "timed out" : "failed"}`);
		}
	}

	return {
		async status() {
			const answer = await get("/localapi/v0/status?peers=false", "status");
			if (answer === null) return null;
			if (answer === "not-found") return warn("LocalAPI status answered HTTP 404");
			return parseStatus(answer.body) ?? warn("LocalAPI status answered an unexpected body");
		},
		async whois(remoteAddr) {
			const answer = await get(
				`/localapi/v0/whois?addr=${encodeURIComponent(remoteAddr)}`,
				"whois",
			);
			if (answer === null || answer === "not-found") return null;
			const whois = parseWhois(answer.body);
			if (whois === "tagged") return null;
			return whois ?? warn("LocalAPI whois answered an unexpected body");
		},
	};
}
