import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { E2E_PI_AGENT_DIR } from "./paths";

export const MCP_STDIO_SERVER = fileURLToPath(
	new URL("../../packages/server/src/agent/mcp/fixtures/stdioServer.ts", import.meta.url),
);
export const USER_MCP_CONFIG = join(E2E_PI_AGENT_DIR, "mcp.json");

export function writeUserMcpServers(mcpServers: Record<string, unknown>): void {
	writeFileSync(USER_MCP_CONFIG, JSON.stringify({ mcpServers }));
}
