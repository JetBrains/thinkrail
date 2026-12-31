import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	LoadedMcpConfig,
	McpExposure,
	McpServerConfig,
	McpServerEntry,
} from "@earendil-works/pi-coding-agent";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import {
	isMcpServerOverride,
	mcpNamespace,
	validateMcpServerConfig as validateSharedFields,
} from "@earendil-works/pi-mcp";
import type { McpProjectOverride, McpToolGrant, Project } from "@thinkrail/contracts";
import {
	hasAuth,
	hasExposures,
	isExposure,
	isJsonObject,
	isMcpFile,
	MCP_EXPOSURES,
} from "./schemas";

// Port of pi's `core/mcp-servers.ts` and `extensions/mcp/config.ts` (MIT, Earendil Works).

const MCP_EXPOSURE_ALIASES: Record<string, McpExposure> = { "codemode-deferred": "codemode" };
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"] as const;

export type McpConfigScope = "global" | "project";

export function globalMcpConfigPath(agentDir: string): string {
	return join(agentDir, "mcp.json");
}

export function projectMcpConfigPath(cwd: string): string {
	return join(cwd, CONFIG_DIR_NAME, "mcp.json");
}

function resolveExposureAlias(value: unknown): unknown {
	return typeof value === "string" ? (MCP_EXPOSURE_ALIASES[value] ?? value) : value;
}

function resolveExposureAliases(value: Record<string, unknown>): Record<string, unknown> {
	const { exposure, toolExposure } = value;
	const resolved = { ...value };
	if (exposure !== undefined) resolved.exposure = resolveExposureAlias(exposure);
	if (isJsonObject(toolExposure)) {
		resolved.toolExposure = Object.fromEntries(
			Object.entries(toolExposure).map(([tool, entry]) => [tool, resolveExposureAlias(entry)]),
		);
	}
	return resolved;
}

function exposureProblem({ exposure, toolExposure }: Record<string, unknown>): string {
	const exposures = MCP_EXPOSURES.map((value) => `"${value}"`).join(", ");
	if (exposure !== undefined && !isExposure(exposure)) {
		return `exposure must be one of ${exposures}`;
	}
	if (!isJsonObject(toolExposure)) return "toolExposure must map tool names to exposures";
	const refused = Object.entries(toolExposure).find(([, value]) => !isExposure(value));
	return `toolExposure "${refused?.[0]}" must be one of ${exposures}`;
}

function callbackProblem(callbackUrl: string | undefined): string | undefined {
	if (callbackUrl === undefined) return undefined;
	const { hostname, pathname } = new URL(callbackUrl);
	return hostname === "[::1]" || pathname !== "/callback"
		? 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback'
		: undefined;
}

export function validateMcpServerConfig(name: string, raw: unknown): McpServerConfig | string {
	const shared = validateSharedFields(name, isJsonObject(raw) ? resolveExposureAliases(raw) : raw, {
		checkMetadataDocumentCallback: callbackProblem,
	});
	if (shared.kind === "invalid") return shared.error;
	const fail = (error: string) => `server "${name}": ${error}`;
	if (!hasExposures(shared.config)) return fail(exposureProblem(shared.config));
	if (shared.kind === "stdio") return shared.config;
	const { config } = shared;
	if (!hasAuth(config)) return fail("auth.provider must be a provider name");
	const { protocol, hostname } = new URL(config.url);
	if (config.auth && protocol !== "https:" && !LOOPBACK_HOSTS.includes(hostname)) {
		return fail("auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]");
	}
	return config;
}

export interface McpConfigFileEntry {
	name: string;
	raw: unknown;
	path: string;
	scope: McpConfigScope;
	override: boolean;
}

export interface LoadedMcpFiles extends LoadedMcpConfig {
	entries: McpConfigFileEntry[];
	fileErrors: { path: string; message: string }[];
}

interface LoadState {
	servers: Map<string, McpServerEntry>;
	errors: string[];
	entries: McpConfigFileEntry[];
	fileErrors: LoadedMcpFiles["fileErrors"];
	autoEnableCodemode?: boolean;
	admitProjectEntry?: (entry: McpConfigFileEntry) => boolean;
}

function readConfigFile(path: string, scope: McpConfigScope, state: LoadState): void {
	const { servers, errors } = state;
	const fileError = (message: string) => {
		errors.push(`${path}: ${message}`);
		state.fileErrors.push({ path, message });
	};
	if (!existsSync(path)) return;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
	} catch (error) {
		fileError(error instanceof Error ? error.message : String(error));
		return;
	}
	if (!isMcpFile(parsed)) {
		fileError('expected an object with an "mcpServers" object');
		return;
	}
	if (typeof parsed.autoEnableCodemode === "boolean") {
		state.autoEnableCodemode = parsed.autoEnableCodemode;
	} else if (parsed.autoEnableCodemode !== undefined) {
		fileError("autoEnableCodemode must be a boolean");
	}
	for (const [name, value] of Object.entries(parsed.mcpServers ?? {})) {
		const entry: McpConfigFileEntry = {
			name,
			raw: value,
			path,
			scope,
			override: scope === "project" && isJsonObject(value) && isMcpServerOverride(value),
		};
		state.entries.push(entry);
		if (scope === "project" && isJsonObject(value) && state.admitProjectEntry?.(entry) === false) {
			continue;
		}
		if (scope === "project" && isJsonObject(value) && isMcpServerOverride(value)) {
			const base = servers.get(name);
			const extra = Object.keys(value).filter(
				(key) => !(OVERRIDE_KEYS as readonly string[]).includes(key),
			);
			if (!base) {
				errors.push(
					`${path}: server "${name}" needs "command" or "url", or a global server to override`,
				);
			} else if (extra.length > 0) {
				errors.push(
					`${path}: server "${name}": an override can only set ${OVERRIDE_KEYS.join(", ")}`,
				);
			} else {
				const config = validateMcpServerConfig(name, { ...base.config, ...value });
				if (typeof config === "string") errors.push(`${path}: ${config}`);
				else servers.set(name, { ...base, config, override: path });
			}
			continue;
		}
		const config = validateMcpServerConfig(name, value);
		if (typeof config === "string") {
			errors.push(`${path}: ${config}`);
			continue;
		}
		const clash = [...servers.keys()].find(
			(other) => other !== name && mcpNamespace(other) === mcpNamespace(name),
		);
		if (clash) {
			errors.push(`${path}: server "${name}" conflicts with "${clash}"`);
			continue;
		}
		if (scope === "project" && "url" in config && config.auth) {
			errors.push(`${path}: server "${name}": auth is only allowed in the global mcp.json`);
			continue;
		}
		servers.set(name, { name, config, source: path, scope });
	}
}

export function loadMcpConfigFiles(options: {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
	admitProjectEntry?: (entry: McpConfigFileEntry) => boolean;
}): LoadedMcpFiles {
	const state: LoadState = {
		servers: new Map(),
		errors: [],
		entries: [],
		fileErrors: [],
		...(options.admitProjectEntry ? { admitProjectEntry: options.admitProjectEntry } : {}),
	};
	readConfigFile(globalMcpConfigPath(options.agentDir), "global", state);
	const projectConfig = options.projectTrusted ? projectMcpConfigPath(options.cwd) : undefined;
	if (projectConfig) readConfigFile(projectConfig, "project", state);
	return {
		servers: [...state.servers.values()],
		...(state.autoEnableCodemode === undefined
			? {}
			: { autoEnableCodemode: state.autoEnableCodemode }),
		errors: state.errors,
		...(projectConfig ? { projectConfig } : {}),
		entries: state.entries,
		fileErrors: state.fileErrors,
	};
}

function canonicalJson(value: unknown, preserveOrder = false): string {
	if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
	if (isJsonObject(value)) {
		const keys = Object.keys(value);
		if (!preserveOrder) keys.sort();
		return `{${keys
			.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], key === "toolExposure")}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

export function fingerprintMcpEntry(name: string, raw: unknown): string {
	return createHash("sha256")
		.update(`${JSON.stringify(name)}:${canonicalJson(raw)}`)
		.digest("hex");
}

export function mcpTargetOf(config: McpServerConfig): string {
	const target =
		"url" in config && typeof config.url === "string"
			? { url: config.url }
			: {
					command: "command" in config ? config.command : null,
					args: "args" in config ? (config.args ?? []) : [],
				};
	return createHash("sha256").update(JSON.stringify(target)).digest("hex");
}

export function mcpToolLabel(server: string, tool: string): string {
	const prefix = `${mcpNamespace(server)}__`;
	return tool.startsWith(prefix) ? tool.slice(prefix.length) : tool;
}

export function grantedMcpTools(
	policy: McpProjectPolicy,
	server: string,
	config: McpServerConfig,
): readonly string[] {
	const grant = policy.toolGrants[server];
	return grant && grant.target === mcpTargetOf(config) ? grant.tools : [];
}

export function normalizeExposureForHost(config: McpServerConfig): McpServerConfig {
	const normalized: McpServerConfig = { ...config };
	if (config.exposure === undefined || config.exposure === "codemode")
		normalized.exposure = "deferred";
	if (config.toolExposure) {
		normalized.toolExposure = Object.fromEntries(
			Object.entries(config.toolExposure).map(([tool, exposure]) => [
				tool,
				exposure === "codemode" ? "deferred" : exposure,
			]),
		);
	}
	return normalized;
}

export interface McpProjectPolicy {
	approvals: Readonly<Record<string, string>>;
	overrides: Readonly<Record<string, McpProjectOverride>>;
	toolGrants: Readonly<Record<string, McpToolGrant>>;
}

// Null-prototype copies, so a server named `__proto__` never reads Object.prototype as its policy.
const ownEntries = <T>(record: Record<string, T> | undefined): Record<string, T> =>
	Object.assign(Object.create(null) as Record<string, T>, record);

export function mcpPolicyOf(
	project: Pick<Project, "mcpApprovals" | "mcpOverrides" | "mcpToolGrants"> | undefined,
): McpProjectPolicy {
	return {
		approvals: ownEntries(project?.mcpApprovals),
		overrides: ownEntries(project?.mcpOverrides),
		toolGrants: ownEntries(project?.mcpToolGrants),
	};
}

export function loadHostMcpConfig(options: {
	agentDir: string;
	cwd: string;
	projectTrusted: boolean;
	policy: McpProjectPolicy;
	disabledInChat?: ReadonlySet<string>;
}): LoadedMcpFiles {
	const { policy, disabledInChat } = options;
	const loaded = loadMcpConfigFiles({
		agentDir: options.agentDir,
		cwd: options.cwd,
		projectTrusted: options.projectTrusted,
		admitProjectEntry: (entry) =>
			policy.approvals[entry.name] === fingerprintMcpEntry(entry.name, entry.raw),
	});
	const servers = loaded.servers.map((server) => {
		const override = server.scope === "global" ? policy.overrides[server.name] : undefined;
		const config: McpServerConfig = { ...server.config };
		if (override?.enabled !== undefined) config.enabled = override.enabled;
		if (override?.exposure !== undefined) config.exposure = override.exposure;
		if (disabledInChat?.has(server.name)) config.enabled = false;
		return { ...server, config: normalizeExposureForHost(config) };
	});
	return { ...loaded, servers };
}
