import type { McpServerConfig } from "@earendil-works/pi-coding-agent";
import { compile, map, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { fieldsOf } from "@thinkrail/shared/checkedJson";

const open = { open: true } as const;

export const MCP_EXPOSURES = ["codemode", "deferred", "direct", "hidden"] as const;
const Exposure = oneOf(MCP_EXPOSURES);
type HttpServerConfig = Extract<McpServerConfig, { url: string }>;

export const isJsonObject = compile(map(unknown())).check;
export const isMcpFile = compile(
	obj({ mcpServers: opt(map(unknown())), autoEnableCodemode: opt(unknown()) }, open),
).check;
export const isExposure = compile(Exposure).check;

export const hasExposures = compile(
	obj(
		fieldsOf<McpServerConfig>()({ exposure: opt(Exposure), toolExposure: opt(map(Exposure)) }),
		open,
	),
).check;
export const hasAuth = compile(
	obj(
		fieldsOf<HttpServerConfig>()({ auth: opt(obj({ provider: str({ minLength: 1 }) }, open)) }),
		open,
	),
).check;
