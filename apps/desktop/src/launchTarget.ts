import { createHash } from "node:crypto";
import { join } from "node:path";

export const DEFAULT_REMOTE_HOST = "localhost";
export const DEFAULT_REMOTE_PORT = 24242;
export const LOCAL_BACKEND_PROFILE_ID = "local";

const PROFILE_HASH_LENGTH = 32;
const MAX_HOST_LENGTH = 255;

export type LaunchTarget =
	| { readonly kind: "local"; readonly backendProfileId: typeof LOCAL_BACKEND_PROFILE_ID }
	| { readonly kind: "remote"; readonly origin: string; readonly backendProfileId: string };

export interface ProfileStatePaths {
	readonly routes: string;
	readonly preferences: string;
	readonly pageZoom: string;
	readonly nativeLabels: string;
}

export function remoteBackendProfileId(origin: string): string {
	const hash = createHash("sha256").update(origin).digest("hex").slice(0, PROFILE_HASH_LENGTH);
	return `remote:${hash}`;
}

export function profileStatePaths(userData: string, backendProfileId: string): ProfileStatePaths {
	if (backendProfileId === LOCAL_BACKEND_PROFILE_ID) {
		return {
			routes: join(userData, "routes.json"),
			preferences: join(userData, "preferences.json"),
			pageZoom: join(userData, "page-zoom.json"),
			nativeLabels: join(userData, "native-labels.json"),
		};
	}
	const slug = backendProfileId.replace(/[^a-zA-Z0-9._-]/g, "_");
	const directory = join(userData, "profiles", slug);
	return {
		routes: join(directory, "routes.json"),
		preferences: join(directory, "preferences.json"),
		pageZoom: join(directory, "page-zoom.json"),
		nativeLabels: join(directory, "native-labels.json"),
	};
}

interface OptionValue {
	readonly value: string;
	readonly consumed: number;
}

function readOptionValue(argv: readonly string[], index: number, flag: string): OptionValue | null {
	const arg = argv[index] as string;
	if (arg === flag) {
		const value = argv[index + 1];
		if (value === undefined) throw new Error(`Missing value for ${flag}`);
		return { value, consumed: 2 };
	}
	if (arg.startsWith(`${flag}=`)) return { value: arg.slice(flag.length + 1), consumed: 1 };
	return null;
}

function parsePort(value: string): number {
	if (!/^\d+$/.test(value)) {
		throw new Error("Invalid --port: expected a whole number from 1 to 65535");
	}
	const port = Number(value);
	if (port < 1 || port > 65535) {
		throw new Error("Invalid --port: expected a whole number from 1 to 65535");
	}
	return port;
}

function parseHost(value: string): string {
	if (value.trim() === "") throw new Error("Invalid --host: expected a hostname or address");
	if (
		value !== value.trim() ||
		value.length > MAX_HOST_LENGTH ||
		value.startsWith("-") ||
		/[\s/?#@\\]/.test(value) ||
		hasControlCharacter(value)
	) {
		throw new Error("Invalid --host: expected a hostname or address");
	}
	return value;
}

function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 31 || code === 127) return true;
	}
	return false;
}

function hostOrigin(host: string, port: number): string {
	const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
	let url: URL;
	try {
		url = new URL(`http://${authority}:${port}`);
	} catch {
		throw new Error("Invalid --host: expected a hostname or address");
	}
	if (
		url.hostname === "" ||
		url.pathname !== "/" ||
		url.search !== "" ||
		url.hash !== "" ||
		url.username !== "" ||
		url.password !== ""
	) {
		throw new Error("Invalid --host: expected a hostname or address");
	}
	return url.origin;
}

function urlOrigin(value: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(
			"Invalid --url: expected an http(s) origin without credentials, path, query or fragment",
		);
	}
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		url.hostname === "" ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		(url.pathname !== "" && url.pathname !== "/")
	) {
		throw new Error(
			"Invalid --url: expected an http(s) origin without credentials, path, query or fragment",
		);
	}
	return url.origin;
}

export function parseLaunchTarget(argv: readonly string[]): LaunchTarget {
	let host: string | undefined;
	let portString: string | undefined;
	let rawUrl: string | undefined;

	for (let index = 0; index < argv.length; index += 1) {
		const hostOption = readOptionValue(argv, index, "--host");
		if (hostOption) {
			host = parseHost(hostOption.value);
			index += hostOption.consumed - 1;
			continue;
		}
		const portOption = readOptionValue(argv, index, "--port");
		if (portOption) {
			portString = portOption.value;
			parsePort(portString);
			index += portOption.consumed - 1;
			continue;
		}
		const urlOption = readOptionValue(argv, index, "--url");
		if (urlOption) {
			rawUrl = urlOption.value;
			urlOrigin(rawUrl);
			index += urlOption.consumed - 1;
		}
	}

	if (rawUrl !== undefined && (host !== undefined || portString !== undefined)) {
		throw new Error("Invalid launch target: --url cannot be combined with --host or --port");
	}
	if (rawUrl !== undefined) {
		const origin = urlOrigin(rawUrl);
		return { kind: "remote", origin, backendProfileId: remoteBackendProfileId(origin) };
	}
	if (host !== undefined || portString !== undefined) {
		const port = portString === undefined ? DEFAULT_REMOTE_PORT : parsePort(portString);
		const origin = hostOrigin(host ?? DEFAULT_REMOTE_HOST, port);
		return { kind: "remote", origin, backendProfileId: remoteBackendProfileId(origin) };
	}
	return { kind: "local", backendProfileId: LOCAL_BACKEND_PROFILE_ID };
}
