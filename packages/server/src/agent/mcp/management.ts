import { existsSync, readFileSync } from "node:fs";
import { getAgentDir, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import { isMcpServerOverride } from "@earendil-works/pi-mcp";
import type { McpExposure, McpProjectOverride } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	fingerprintMcpEntry,
	globalMcpConfigPath,
	loadHostMcpConfig,
	type McpProjectPolicy,
	projectMcpConfigPath,
	validateMcpServerConfig,
} from "./config";
import { isJsonObject, isMcpFile } from "./schemas";
import {
	addMcpServerConfig,
	assertProjectMcpConfigWritable,
	McpConfigPathUnsafeError,
	removeMcpServerConfig,
	updateMcpServerConfig,
} from "./writers";

export function effectiveMcpServerConfig(options: {
	cwd: string;
	projectTrusted: boolean;
	policy: McpProjectPolicy;
	name: string;
}): McpServerConfig | undefined {
	return loadHostMcpConfig({ ...options, agentDir: getAgentDir() }).servers.find(
		(server) => server.name === options.name,
	)?.config;
}

export type McpConfigFile = { scope: "user" } | { scope: "project"; worktree: string };

const filePath = (file: McpConfigFile): string =>
	file.scope === "user" ? globalMcpConfigPath(getAgentDir()) : projectMcpConfigPath(file.worktree);

function writablePath(file: McpConfigFile): string {
	const path = filePath(file);
	if (file.scope === "user") return path;
	try {
		assertProjectMcpConfigWritable(file.worktree, path);
	} catch (error) {
		if (error instanceof McpConfigPathUnsafeError)
			throw new CodedError("MCP_PATH_UNSAFE", error.message);
		throw error;
	}
	return path;
}

function readRawEntry(path: string, name: string): unknown {
	if (!existsSync(path)) return undefined;
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
		const servers = isMcpFile(parsed) ? parsed.mcpServers : undefined;
		return servers && Object.hasOwn(servers, name) ? servers[name] : undefined;
	} catch {
		return undefined;
	}
}

function readEntry(path: string, name: string): Record<string, unknown> | undefined {
	const entry = readRawEntry(path, name);
	return isJsonObject(entry) ? entry : undefined;
}

function invalid(message: string): CodedError {
	return new CodedError("MCP_CONFIG_INVALID", message);
}

export function writeMcpServerEntry(
	file: McpConfigFile,
	options: { name: string; entry: Record<string, unknown>; mode: "add" | "update" },
): string | undefined {
	const { name, entry, mode } = options;
	const validated = validateMcpServerConfig(name, entry);
	if (typeof validated === "string") throw invalid(validated);
	if (file.scope === "project" && "url" in validated && validated.auth) {
		throw invalid(`server "${name}": auth is only allowed in the global mcp.json`);
	}
	const path = writablePath(file);
	const existing = readRawEntry(path, name);
	if (mode === "add" && existing !== undefined)
		throw invalid(`An MCP server named "${name}" already exists`);
	if (mode === "update" && !isJsonObject(existing))
		throw invalid(`No MCP server named "${name}" in ${path}`);
	addMcpServerConfig(path, name, entry);
	return file.scope === "project" ? fingerprintMcpEntry(name, entry) : undefined;
}

export function removeMcpServerEntry(file: McpConfigFile, name: string): void {
	const path = writablePath(file);
	if (!removeMcpServerConfig(path, name)) {
		throw invalid(`No MCP server named "${name}" in ${path}`);
	}
}

export function mcpEntryFingerprint(file: McpConfigFile, name: string): string | undefined {
	const entry = readRawEntry(filePath(file), name);
	return entry === undefined ? undefined : fingerprintMcpEntry(name, entry);
}

export function setUserMcpEntryFields(
	name: string,
	patch: { enabled?: boolean; exposure?: Exclude<McpExposure, "codemode"> },
): void {
	if (patch.enabled === undefined && patch.exposure === undefined) return;
	const path = filePath({ scope: "user" });
	if (!isJsonObject(readRawEntry(path, name)))
		throw invalid(`No MCP server named "${name}" in ${path}`);
	updateMcpServerConfig(path, name, patch);
}

export function shareMcpOverrideWithRepo(options: {
	worktree: string;
	name: string;
	override: McpProjectOverride;
	approvedFingerprint: string | undefined;
}): string {
	const { name } = options;
	const userEntry = readEntry(filePath({ scope: "user" }), name);
	if (!userEntry || isMcpServerOverride(userEntry)) {
		throw invalid(`"${name}" is no longer defined in your mcp.json — nothing to share.`);
	}
	const path = writablePath({ scope: "project", worktree: options.worktree });
	const existing = readRawEntry(path, name);
	if (existing !== undefined && (!isJsonObject(existing) || !isMcpServerOverride(existing))) {
		throw invalid(
			`The repository's .pi/mcp.json already defines "${name}" — edit that entry instead.`,
		);
	}
	if (
		existing !== undefined &&
		fingerprintMcpEntry(name, existing) !== options.approvedFingerprint
	) {
		throw invalid(
			`The repository's override for "${name}" isn't approved — review it before sharing.`,
		);
	}
	updateMcpServerConfig(path, name, options.override, { override: true });
	const written = readEntry(path, name);
	if (!written) throw invalid(`Could not write the override for "${name}"`);
	return fingerprintMcpEntry(name, written);
}
