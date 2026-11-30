import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { defaultSessionDirFor, writeFixtureSession } from "@thinkrail/server/history-test-fixtures";
import { removeTree } from "@thinkrail/shared/removeTree";
import { toolHomeEnv } from "@thinkrail/shared/toolHomes";
import { within } from "./lifecycle";

export interface ArtifactResources {
	readonly skillsDir: string;
	readonly trashHelpers: {
		readonly macos: string;
		readonly windows: string;
	};
}

export interface RunningArtifactHost {
	readonly origin: string;
	readonly resources: ArtifactResources;
	stop(): Promise<void>;
}

export interface ArtifactHostAdapter {
	readonly name: string;
	launch(env: Record<string, string>, label: string): Promise<RunningArtifactHost>;
}

const MALFORMED_MERMAID = "flowchart LR\n A -->";
const ASK_PROMPT = "Ask the runtime question.";
const GROUP_PROMPT = "Report the group working directory.";
const ASK_TOOL_CALL_ID = "artifact-ask";
const ASK_QUESTION = {
	questions: [
		{
			question: "Which runtime?",
			header: "Runtime",
			options: [
				{ label: "Bun", description: "fast" },
				{ label: "Node", description: "compatible" },
			],
		},
	],
};
const ASK_ANSWER = {
	cancelled: false,
	answers: [{ questionIndex: 0, question: "Which runtime?", kind: "option", answer: "Bun" }],
};

const EXTENSION_NAME = "artifact-probe-extension";
const EXTENSION_TOOL = "artifact_extension_probe";
const EXTENSION_PROMPT = "Probe the installed extension.";
const EXTENSION_WEB = "export default { name: 'artifact-probe-extension', toolRenderers: {} };\n";
const EXTENSION_STYLES = ".artifact-probe-a { color: red; }\n";
const EXTENSION_SERVER = `import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { label } from "./label.ts";
export default {
  name: ${JSON.stringify(EXTENSION_NAME)},
  title: "Artifact probe",
  extensions: [
    (pi) => {
      pi.registerTool({
        name: ${JSON.stringify(EXTENSION_TOOL)},
        label: label(),
        description: "Reports whether this extension shares the host's pi",
        parameters: Type.Object({}),
        async execute(_id, _params, _signal, _onUpdate, ctx) {
          const identity = {
            sessionManager: ctx.sessionManager instanceof SessionManager,
            createAgentSession: typeof createAgentSession === "function",
          };
          return { content: [{ type: "text", text: JSON.stringify(identity) }], details: identity };
        },
      });
    },
  ],
};
`;

function writeInstalledExtension(root: string, dataDir: string): string {
	const folder = join(root, "installed-extension");
	mkdirSync(join(folder, "server"), { recursive: true });
	mkdirSync(join(folder, "dist"), { recursive: true });
	writeFileSync(
		join(folder, "package.json"),
		JSON.stringify({
			name: EXTENSION_NAME,
			version: "1.0.0",
			type: "module",
			thinkrail: {
				api: "1.0",
				server: "server/index.ts",
				web: "dist/web.js",
				styles: "dist/web.css",
			},
		}),
	);
	writeFileSync(join(folder, "server", "index.ts"), EXTENSION_SERVER);
	writeFileSync(
		join(folder, "server", "label.ts"),
		'export const label = () => "Artifact probe";\n',
	);
	writeFileSync(join(folder, "dist", "web.js"), EXTENSION_WEB);
	writeFileSync(join(folder, "dist", "web.css"), EXTENSION_STYLES);
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [folder] }));
	return folder;
}

interface ListedExtension {
	name: string;
	kind?: string;
	state?: string;
	error?: string;
	tools: string[];
	web?: { url: string; styles?: string };
}

async function assertInstalledExtensionLoaded(socket: WebSocket, origin: string): Promise<void> {
	let entry: ListedExtension | undefined;
	for (let attempt = 0; attempt < 120; attempt += 1) {
		const catalog = (await within(
			rpc(socket, "extension.list", {}),
			10_000,
			"extension.list",
		)) as ListedExtension[];
		entry = catalog.find((candidate) => candidate.name === EXTENSION_NAME);
		if (entry?.state) break;
		await Bun.sleep(250);
	}
	assert(entry, "the installed extension never reached extension.list");
	assert(
		entry.kind === "installed" && entry.state === "loaded",
		`the installed extension did not load on the host's pi: ${entry.state} ${entry.error ?? ""}`,
	);
	assert(entry.tools.includes(EXTENSION_TOOL), `the installed extension lists ${entry.tools}`);
	assert(entry.web?.styles, "the installed extension's web half has no URLs");
	for (const [url, type, body] of [
		[entry.web.url, "text/javascript", EXTENSION_WEB],
		[entry.web.styles, "text/css", EXTENSION_STYLES],
	] as const) {
		const response = await within(fetch(`${origin}${url}`), 10_000, `GET ${url}`);
		assert(response.ok, `${url} answered ${response.status}`);
		assert(
			response.headers.get("content-type")?.startsWith(type),
			`${url} is served as ${response.headers.get("content-type")}`,
		);
		assert(response.headers.get("x-content-type-options") === "nosniff", `${url} lacks nosniff`);
		assert((await response.text()) === body, `${url} served other bytes`);
	}
}

async function assertInstalledExtensionTool(
	socket: WebSocket,
	workspaceId: string,
	sessionId: string,
): Promise<void> {
	await within(
		rpc(socket, "session.prompt", { sessionId, text: EXTENSION_PROMPT }),
		10_000,
		"session.prompt",
	);
	let result: { isError?: boolean; content?: unknown } | undefined;
	for (let attempt = 0; attempt < 240 && !result; attempt += 1) {
		const transcript = (await within(
			rpc(socket, "session.getMessages", { sessionId, workspaceId }),
			10_000,
			"session.getMessages",
		)) as { messages: { role: string; toolName?: string; isError?: boolean; content?: unknown }[] };
		result = transcript.messages.find(
			(message) => message.role === "toolResult" && message.toolName === EXTENSION_TOOL,
		);
		if (!result) await Bun.sleep(250);
	}
	assert(result, "the installed extension's tool never ran in the artifact session");
	const text = Array.isArray(result.content)
		? result.content.map((block) => (block as { text?: string }).text ?? "").join("")
		: "";
	assert(
		result.isError !== true &&
			text === JSON.stringify({ sessionManager: true, createAgentSession: true }),
		`the installed extension does not share the host's pi: ${text}`,
	);
}

const MCP_STDIO_FIXTURE = `import { createInterface } from "node:readline";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === "initialize")
    return reply(message.id, {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "artifact-smoke", version: "1.0.0" },
    });
  if (message.method === "tools/list")
    return reply(message.id, {
      tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } }],
    });
  return reply(message.id, { content: [{ type: "text", text: "ok" }] });
});
`;

function startNeedsSignInServer(): { url: string; stop: () => void } {
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const { pathname, origin } = new URL(request.url);
			if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
				return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
			}
			if (pathname === "/.well-known/oauth-authorization-server") {
				return Response.json({
					issuer: origin,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/token`,
					registration_endpoint: `${origin}/register`,
					response_types_supported: ["code"],
					code_challenge_methods_supported: ["S256"],
				});
			}
			return new Response("unauthorized", {
				status: 401,
				headers: {
					"WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
				},
			});
		},
	});
	return { url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}

function writeMcpFixtures(root: string, agentDir: string, httpUrl: string): void {
	const fixture = join(root, "mcp-stdio-fixture.mjs");
	writeFileSync(fixture, MCP_STDIO_FIXTURE);
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "mcp.json"),
		JSON.stringify({
			mcpServers: {
				"smoke-stdio": { command: process.execPath, args: [fixture], exposure: "direct" },
				"smoke-oauth": { url: httpUrl, exposure: "direct" },
			},
		}),
	);
}

async function assertMcpServersReported(
	socket: WebSocket,
	workspaceId: string,
	sessionId: string,
): Promise<void> {
	const until = Date.now() + 30_000;
	for (;;) {
		const listed = (await within(rpc(socket, "mcp.list", { workspaceId }), 10_000, "mcp.list")) as {
			statuses?: {
				sessionId: string;
				servers: { name: string; state: string; toolCount?: number }[];
			}[];
		};
		const servers = listed.statuses?.find((snapshot) => snapshot.sessionId === sessionId)?.servers;
		const stdio = servers?.find((server) => server.name === "smoke-stdio");
		const http = servers?.find((server) => server.name === "smoke-oauth");
		if (stdio?.state === "connected" && stdio.toolCount === 1 && http?.state === "needs-sign-in")
			return;
		if (Date.now() > until) {
			throw new Error(`the MCP engine did not report both fixtures: ${JSON.stringify(servers)}`);
		}
		await Bun.sleep(250);
	}
}

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message);
}

async function connectRpc(baseUrl: string): Promise<WebSocket> {
	const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws?protocol=149`);
	await new Promise<void>((resolve, reject) => {
		socket.addEventListener("open", () => resolve(), { once: true });
		socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")), {
			once: true,
		});
	});
	return socket;
}

let requestSequence = 0;
function rpc(socket: WebSocket, method: string, params: unknown): Promise<unknown> {
	const id = `artifact_${++requestSequence}`;
	return new Promise((resolve, reject) => {
		const onMessage = (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			const frame = JSON.parse(event.data) as {
				id?: string;
				ok?: boolean;
				result?: unknown;
				error?: string;
			};
			if (frame.id !== id) return;
			socket.removeEventListener("message", onMessage);
			if (frame.ok) resolve(frame.result);
			else reject(new Error(frame.error ?? `${method} failed`));
		};
		socket.addEventListener("message", onMessage);
		socket.send(JSON.stringify({ id, method, params }));
	});
}

function assertExternalModel(models: unknown): asserts models is Record<string, unknown>[] {
	assert(Array.isArray(models), "model.list did not return an array");
	assert(
		models.some(
			(model) =>
				typeof model === "object" &&
				model !== null &&
				(model as { provider?: string; id?: string; name?: string }).provider ===
					"compiled-external" &&
				(model as { provider?: string; id?: string; name?: string }).id ===
					"compiled-external-model" &&
				(model as { provider?: string; id?: string; name?: string }).name ===
					"Compiled external extension model (.pi)",
		),
		"global external extension model (value-importing pi) is missing",
	);
}

async function assertCentralConfigured(socket: WebSocket, label: string): Promise<void> {
	let state: unknown;
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const status = (await within(
			rpc(socket, "provider.status", {}),
			10_000,
			`${label} status`,
		)) as {
			jbcentral?: { state?: unknown };
		};
		state = status.jbcentral?.state;
		if (state === "configured") return;
		if (state !== "configuring") break;
		await Bun.sleep(250);
	}
	throw new Error(`${label} Central state is ${JSON.stringify(state)}, expected configured`);
}

async function assertStrictVisualizeValidation(
	socket: WebSocket,
	workspaceId: string,
	sessionId: string,
): Promise<void> {
	await within(
		rpc(socket, "session.prompt", { sessionId, text: "Draw the broken flowchart." }),
		10_000,
		"session.prompt",
	);
	for (let attempt = 0; attempt < 240; attempt += 1) {
		const states = (await within(
			rpc(socket, "session.stateList", {}),
			10_000,
			"session.stateList",
		)) as { sessionId: string; state: { execution: string; completion: unknown } }[];
		const state = states.find((entry) => entry.sessionId === sessionId)?.state;
		if (state?.execution === "idle" && state.completion !== null) break;
		await Bun.sleep(250);
	}
	const transcript = (await within(
		rpc(socket, "session.getMessages", { sessionId, workspaceId }),
		10_000,
		"session.getMessages",
	)) as { messages: { role: string; toolName?: string; isError?: boolean; content?: unknown }[] };
	const result = transcript.messages.find(
		(message) => message.role === "toolResult" && message.toolName === "visualize",
	);
	assert(result, "the scripted visualize tool call never executed in the artifact session");
	assert(result.isError === true, "strict mermaid validation accepted a dangling flowchart edge");
	const text = Array.isArray(result.content)
		? result.content.map((block) => (block as { text?: string }).text ?? "").join("\n")
		: "";
	assert(
		/invalid Mermaid syntax in `mermaid`/.test(text) && /Parse error/.test(text),
		`visualize rejected the diagram without the strict mermaid parse error: ${text}`,
	);
}

async function sessionState(
	socket: WebSocket,
	sessionId: string,
): Promise<{ execution: string; completion: unknown; needsInput: { kind: string } | null }> {
	const states = (await within(
		rpc(socket, "session.stateList", {}),
		10_000,
		"session.stateList",
	)) as {
		sessionId: string;
		state: { execution: string; completion: unknown; needsInput: { kind: string } | null };
	}[];
	const state = states.find((entry) => entry.sessionId === sessionId)?.state;
	assert(state, `session ${sessionId} is missing from session.stateList`);
	return state;
}

async function assertAskUserQuestionRoundTrip(
	socket: WebSocket,
	workspaceId: string,
	sessionId: string,
): Promise<void> {
	const prompting = rpc(socket, "session.prompt", { sessionId, text: ASK_PROMPT });
	prompting.catch(() => {});
	let asked = false;
	for (let attempt = 0; attempt < 240 && !asked; attempt += 1) {
		asked = (await sessionState(socket, sessionId)).needsInput?.kind === "tool-response";
		if (!asked) await Bun.sleep(250);
	}
	assert(asked, "the scripted ask_user_question call never blocked the artifact session");
	await within(
		rpc(socket, "session.respondToTool", {
			sessionId,
			toolCallId: ASK_TOOL_CALL_ID,
			response: ASK_ANSWER,
		}),
		10_000,
		"session.respondToTool",
	);
	await within(prompting, 30_000, "session.prompt acknowledgement");
	for (let attempt = 0; attempt < 240; attempt += 1) {
		const state = await sessionState(socket, sessionId);
		if (state.execution === "idle" && state.completion !== null) break;
		await Bun.sleep(250);
	}
	const transcript = (await within(
		rpc(socket, "session.getMessages", { sessionId, workspaceId }),
		10_000,
		"session.getMessages",
	)) as {
		messages: { role: string; toolCallId?: string; isError?: boolean; details?: unknown }[];
	};
	const result = transcript.messages.find(
		(message) => message.role === "toolResult" && message.toolCallId === ASK_TOOL_CALL_ID,
	);
	assert(result, "the answered ask_user_question call left no tool result in the transcript");
	assert(result.isError !== true, "the answered ask_user_question call persisted as an error");
	assert(
		JSON.stringify(result.details) === JSON.stringify(ASK_ANSWER),
		`the persisted answer differs from the one sent: ${JSON.stringify(result.details)}`,
	);
}

interface QueryProbeContext {
	readonly socket: WebSocket;
	readonly sessionId: string;
}

async function assertSessionInsightsListsTheChat({
	socket,
	sessionId,
}: QueryProbeContext): Promise<void> {
	const until = Date.now() + 30_000;
	for (;;) {
		const listed = (await within(
			rpc(socket, "extension.query", {
				extension: "session-insights",
				method: "sessions.list",
				params: { scope: { kind: "all" }, fresh: true },
			}),
			10_000,
			"session-insights sessions.list",
		)) as { state?: { phase?: unknown; indexed?: unknown }; rows?: unknown };
		const { state, rows } = listed;
		assert(
			typeof state?.phase === "string" &&
				["cold", "refreshing", "ready"].includes(state.phase) &&
				typeof state.indexed === "number",
			`sessions.list answered without an index state: ${JSON.stringify(listed)}`,
		);
		assert(Array.isArray(rows), `sessions.list answered without rows: ${JSON.stringify(listed)}`);
		const listsChat = rows.some(
			(row) =>
				typeof row === "object" &&
				row !== null &&
				(row as { sessionId?: unknown }).sessionId === sessionId,
		);
		if (state.phase === "ready" && listsChat) return;
		if (Date.now() > until) {
			throw new Error(
				`session-insights never listed the artifact chat ${sessionId}: ${JSON.stringify({ state, rows: rows.length })}`,
			);
		}
		await Bun.sleep(250);
	}
}

const QUERY_PROBES: Readonly<Record<string, (context: QueryProbeContext) => Promise<void>>> = {
	"session-insights": assertSessionInsightsListsTheChat,
};

const SKILL_PROBES: Readonly<Record<string, string>> = {
	"tomato-issue-workflow": "tomato-issue-workflow",
};

async function assertRegistryExtensionsLoad(context: QueryProbeContext): Promise<void> {
	const catalog = (
		(await within(rpc(context.socket, "extension.list", {}), 10_000, "extension.list")) as {
			name: string;
			tools: string[];
			hasParentExtensions?: boolean;
			apiVersion?: number;
			kind?: string;
		}[]
	).filter((entry) => entry.kind !== "installed");
	assert(catalog.length > 0, "extension.list returned no registry extensions");
	for (const { name, tools, hasParentExtensions, apiVersion } of catalog) {
		const factories = hasParentExtensions !== false;
		const queries = apiVersion !== undefined;
		const skill = SKILL_PROBES[name];
		assert(
			factories || queries || skill,
			`registry extension ${name} declares no probed factories, queries or skills`,
		);
		if (factories) {
			assert(tools.length > 0, `registry extension ${name} registered no tools in the artifact`);
		}
		if (queries) {
			const probe = QUERY_PROBES[name];
			assert(probe, `registry extension ${name} declares queries but the smoke has no query probe`);
			await probe(context);
		}
		if (skill) {
			const commands = await within(
				rpc(context.socket, "session.getCommands", { sessionId: context.sessionId }),
				10_000,
				`${name} skill command`,
			);
			assert(
				Array.isArray(commands) && commands.some((entry) => entry?.name === `skill:${skill}`),
				`registry extension ${name} omitted its skill command in the artifact`,
			);
		}
	}
}

async function assertOAuthLoginReachesAuthUrl(socket: WebSocket): Promise<void> {
	let loginId: string | undefined;
	const authUrl = new Promise<string>((resolve, reject) => {
		const settle = (fn: () => void) => {
			socket.removeEventListener("message", onPush);
			fn();
		};
		const onPush = (event: MessageEvent) => {
			if (typeof event.data !== "string") return;
			const message = JSON.parse(event.data) as {
				channel?: string;
				data?: {
					loginId?: string;
					frame?: {
						kind: string;
						url?: string;
						message?: string;
						options?: { id: string; label: string }[];
					};
				};
			};
			if (message.channel !== "provider.login" || !message.data?.frame) return;
			const { loginId: pushLoginId, frame } = message.data;
			if (frame.kind === "select") {
				const browser = frame.options?.find((option) =>
					/browser/i.test(`${option.id} ${option.label}`),
				);
				const optionId = browser?.id ?? frame.options?.[0]?.id;
				if (!optionId || !pushLoginId) {
					settle(() => reject(new Error(`unanswerable select frame: ${JSON.stringify(frame)}`)));
					return;
				}
				rpc(socket, "provider.loginReply", { loginId: pushLoginId, value: optionId }).catch(
					(error) =>
						settle(() => reject(error instanceof Error ? error : new Error(String(error)))),
				);
				return;
			}
			if (frame.kind === "authUrl") settle(() => resolve(frame.url ?? ""));
			if (frame.kind === "error") {
				settle(() => reject(new Error(`login flow failed: ${frame.message}`)));
			}
		};
		socket.addEventListener("message", onPush);
		rpc(socket, "provider.loginStart", { providerId: "openai-codex" }).then(
			(result) => {
				loginId = (result as { loginId?: string }).loginId;
			},
			(error) => settle(() => reject(error instanceof Error ? error : new Error(String(error)))),
		);
	});
	try {
		const reached = await within(authUrl, 30_000, "Codex OAuth auth URL");
		assert(reached.includes("auth.openai.com"), `unexpected auth URL: ${reached}`);
	} finally {
		if (loginId !== undefined) rpc(socket, "provider.loginCancel", { loginId }).catch(() => {});
	}
}

export function hostEnvironment(
	overrides: Record<string, string>,
	unset: string[] = [],
	env: Record<string, string | undefined> = process.env,
): Record<string, string> {
	const shadowed = new Set([...Object.keys(overrides), ...unset].map((name) => name.toLowerCase()));
	const inherited: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		if (value !== undefined && !shadowed.has(name.toLowerCase())) inherited[name] = value;
	}
	return { ...inherited, ...overrides };
}

function createCentralExecutable(fakeBinDir: string): void {
	if (process.platform !== "win32") {
		writeFileSync(
			join(fakeBinDir, "central"),
			'#!/bin/sh\n[ "$1" = "--version" ] || exit 8\nprintf \'central 1.6.2 (synthetic artifact metadata)\\n\'\n',
			{ mode: 0o755 },
		);
		return;
	}
	const source = join(fakeBinDir, "central.ts");
	writeFileSync(
		source,
		'if (process.argv[2] !== "--version") process.exit(8); console.log("central 1.6.2 (synthetic artifact metadata)");\n',
	);
	const build = Bun.spawnSync([
		process.execPath,
		"build",
		"--compile",
		source,
		"--outfile",
		join(fakeBinDir, "central.exe"),
	]);
	assert(build.success, `could not build the synthetic Central executable: ${build.stderr}`);
}

export async function runArtifactHostProbes(adapter: ArtifactHostAdapter): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), `thinkrail-${adapter.name}-artifact-`));
	const homeDir = join(root, "home");
	const fakeBinDir = join(root, "no-pi-bin");
	const projectDir = join(root, "group", "project");
	const groupMarker = `group-cwd:${crypto.randomUUID()}`;
	const agentDir = join(root, "pi-agent");
	mkdirSync(homeDir, { recursive: true });
	mkdirSync(fakeBinDir, { recursive: true });
	createCentralExecutable(fakeBinDir);
	const centralArtifact = join(homeDir, ".pi", "agent", "extensions", "jetbrains-central.ts");
	mkdirSync(dirname(centralArtifact), { recursive: true });
	writeFileSync(
		centralArtifact,
		`import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
const api = "compiled-external-faux";
const model = {
  id: "compiled-external-model",
  name: \`Compiled external extension model (\${CONFIG_DIR_NAME})\`,
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100000,
  maxTokens: 4096,
  api,
};
if (clampThinkingLevel(model, "high") !== "off") throw new Error("pi-ai/models alias failed");
const faux = createFauxCore({ api, provider: "compiled-external", models: [model] });
const respond = (context) => {
  faux.appendResponses([respond]);
  const last = context.messages[context.messages.length - 1];
  if (last && last.role === "toolResult") return fauxAssistantMessage("Tool call attempted.");
  if (last && last.role === "user" && JSON.stringify(last.content).includes(${JSON.stringify(EXTENSION_PROMPT)}))
    return fauxAssistantMessage([fauxToolCall(${JSON.stringify(EXTENSION_TOOL)}, {})], { stopReason: "toolUse" });
  if (last && last.role === "user" && JSON.stringify(last.content).includes(${JSON.stringify(GROUP_PROMPT)}))
    return fauxAssistantMessage([fauxToolCall("bash", { command: "pwd -P && cat .artifact-group-cwd" })], { stopReason: "toolUse" });
  if (last && last.role === "user" && JSON.stringify(last.content).includes(${JSON.stringify(ASK_PROMPT)}))
    return fauxAssistantMessage(
      [fauxToolCall("ask_user_question", ${JSON.stringify(ASK_QUESTION)}, { id: ${JSON.stringify(ASK_TOOL_CALL_ID)} })],
      { stopReason: "toolUse" },
    );
  return fauxAssistantMessage(
    [fauxToolCall("visualize", { type: "diagram", mermaid: ${JSON.stringify(MALFORMED_MERMAID)} })],
    { stopReason: "toolUse" },
  );
};
faux.setResponses([respond]);
export default function syntheticExternalExtension(pi) {
  pi.registerProvider("compiled-external", {
    api,
    baseUrl: "https://compiled-extension.invalid",
    apiKey: "synthetic-smoke-key",
    models: [model],
    streamSimple: faux.streamSimple,
  });
}
`,
	);
	const inheritedPath = (process.env.PATH ?? "")
		.split(delimiter)
		.filter((directory) => directory && !Bun.which("pi", { PATH: directory }));
	const noPiPath = [fakeBinDir, ...inheritedPath].join(delimiter);
	assert(!Bun.which("pi", { PATH: noPiPath }), "probe PATH unexpectedly contains pi");
	assert(Bun.which("git", { PATH: noPiPath }), "probe PATH does not contain git");

	const skillDir = join(projectDir, ".claude", "skills", "compiled-portable");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(
		join(skillDir, "SKILL.md"),
		"---\nname: compiled-portable\ndescription: Compiled portable smoke skill\n---\n\n# Smoke\n",
	);
	for (const command of [
		["git", "-C", projectDir, "init", "-b", "main"],
		["git", "-C", projectDir, "add", "."],
		[
			"git",
			"-C",
			projectDir,
			"-c",
			"user.name=ThinkRail Smoke",
			"-c",
			"user.email=smoke@thinkrail.invalid",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"--quiet",
			"-m",
			"seed artifact project",
		],
	]) {
		assert(Bun.spawnSync(command).success, `fixture command failed: ${command.join(" ")}`);
	}

	const baseEnv: Record<string, string> = {
		PI_OFFLINE: "1",
		...toolHomeEnv(homeDir),
		PATH: noPiPath,
		THINKRAIL_NO_ANALYTICS: "1",
		CI: "1",
	};
	let defaultHost: RunningArtifactHost | undefined;
	let customHost: RunningArtifactHost | undefined;
	let socket: WebSocket | undefined;
	const needsSignIn = startNeedsSignInServer();
	try {
		const defaultEnv = hostEnvironment(
			{
				...baseEnv,
				THINKRAIL_DATA_DIR: join(root, "default-data"),
				XDG_CACHE_HOME: join(root, "default-cache"),
			},
			["PI_CODING_AGENT_DIR"],
		);
		defaultHost = await adapter.launch(defaultEnv, "default-agent");
		socket = await within(connectRpc(defaultHost.origin), 10_000, "default host WebSocket");
		assertExternalModel(await within(rpc(socket, "model.list", {}), 20_000, "default model.list"));
		await assertCentralConfigured(socket, "default-agent");
		socket.close();
		socket = undefined;
		await defaultHost.stop();
		defaultHost = undefined;

		writeInstalledExtension(root, join(root, "data"));
		const customEnv = hostEnvironment({
			...baseEnv,
			THINKRAIL_DATA_DIR: join(root, "data"),
			PI_CODING_AGENT_DIR: agentDir,
			XDG_CACHE_HOME: join(root, "cache"),
		});
		customHost = await adapter.launch(customEnv, "custom-agent");
		const health = await within(fetch(`${customHost.origin}/health`), 10_000, "GET /health");
		assert(health.ok && (await health.text()) === "ok", `/health answered ${health.status}`);
		const index = await within(fetch(customHost.origin), 10_000, "GET /");
		const indexHtml = await index.text();
		assert(
			index.ok &&
				indexHtml.includes("<title>oh-my-thinkrail</title>") &&
				indexHtml.includes('id="root"'),
			"web UI was not served",
		);
		socket = await within(connectRpc(customHost.origin), 10_000, "custom host WebSocket");
		const models = await within(rpc(socket, "model.list", {}), 20_000, "custom model.list");
		assertExternalModel(models);
		await assertCentralConfigured(socket, "custom-agent");
		const externalModel = models.find(
			(model) => model.provider === "compiled-external" && model.id === "compiled-external-model",
		);
		assert(externalModel, "external model lookup failed after assertion");

		const project = (await within(
			rpc(socket, "project.open", { path: projectDir }),
			10_000,
			"project.open",
		)) as { id?: string };
		assert(project.id, "project.open returned no project id");
		const workspaces = (await within(
			rpc(socket, "workspace.list", { projectId: project.id }),
			10_000,
			"workspace.list",
		)) as { id?: string; kind?: string; worktreePath?: string }[];
		const workspace = workspaces.find((entry) => entry.kind === "default");
		assert(workspace?.id && workspace.worktreePath, "Default workspace is missing");
		const transcript = writeFixtureSession(defaultSessionDirFor(agentDir, workspace.worktreePath), {
			cwd: resolve(workspace.worktreePath),
			name: "artifact trash probe",
			messages: [{ role: "user", text: "move to trash", timestamp: Date.now() }],
		});
		await within(
			rpc(socket, "session.delete", { sessionId: transcript.id, workspaceId: workspace.id }),
			10_000,
			"session.delete",
		);
		assert(!existsSync(transcript.path), "session.delete left the transcript on disk");
		await within(
			rpc(socket, "project.setTrust", { id: project.id, trusted: true }),
			10_000,
			"trust",
		);
		const skills = await within(
			rpc(socket, "skill.list", { projectId: project.id }),
			30_000,
			"skill.list",
		);
		assert(Array.isArray(skills), "skill.list did not return an array");
		const portable = skills.find(
			(entry) =>
				typeof entry === "object" &&
				entry !== null &&
				(entry as { name?: string }).name === "skill:compiled-portable",
		) as { description?: string; sourceInfo?: { scope?: string } } | undefined;
		assert(portable?.description === "Compiled portable smoke skill", "portable skill is missing");
		assert(portable.sourceInfo?.scope === "project", "portable skill provenance is wrong");
		assert(
			skills.some(
				(entry) =>
					typeof entry === "object" &&
					entry !== null &&
					(entry as { name?: string }).name === "skill:brainstorming",
			),
			"bundled workflow skill is missing",
		);
		await assertInstalledExtensionLoaded(socket, customHost.origin);
		writeMcpFixtures(root, agentDir, needsSignIn.url);
		const created = (await within(
			rpc(socket, "session.create", { workspaceId: workspace.id, model: externalModel }),
			30_000,
			"session.create with bundled factories",
		)) as { sessionId?: string };
		assert(created.sessionId, "session.create returned no session id");
		await assertMcpServersReported(socket, workspace.id, created.sessionId);
		const commands = await within(
			rpc(socket, "session.getCommands", { sessionId: created.sessionId }),
			10_000,
			"session.getCommands",
		);
		assert(Array.isArray(commands), "session.getCommands did not return an array");
		assert(
			commands.some(
				(entry) =>
					typeof entry === "object" &&
					entry !== null &&
					(entry as { name?: string }).name === "skill:brainstorming",
			),
			"session resource loader omitted bundled skills",
		);
		await assertStrictVisualizeValidation(socket, workspace.id, created.sessionId);
		await assertAskUserQuestionRoundTrip(socket, workspace.id, created.sessionId);
		await assertInstalledExtensionTool(socket, workspace.id, created.sessionId);
		await assertRegistryExtensionsLoad({ socket, sessionId: created.sessionId });
		writeFileSync(join(dirname(projectDir), ".artifact-group-cwd"), groupMarker);
		const group = (await rpc(socket, "project.importGroup", {
			root: dirname(projectDir),
			paths: ["project"],
		})) as { projects: { projectGroup?: { id: string } }[] };
		const groupId = group.projects[0]?.projectGroup?.id;
		assert(groupId, "artifact group import has no identity");
		const groupContext = (await rpc(socket, "project.openGroup", { groupId })) as {
			workspace: { id: string; kind?: string };
		};
		assert(groupContext.workspace.kind === "group", "group borrowed a repository workspace");
		const groupSession = (await rpc(socket, "session.create", {
			workspaceId: groupContext.workspace.id,
			model: externalModel,
		})) as { sessionId: string };
		await within(
			rpc(socket, "session.prompt", { sessionId: groupSession.sessionId, text: GROUP_PROMPT }),
			10_000,
			"group prompt",
		);
		let cwdConfirmed = false;
		for (let attempt = 0; attempt < 120; attempt += 1) {
			const transcript = (await rpc(socket, "session.getMessages", {
				workspaceId: groupContext.workspace.id,
				sessionId: groupSession.sessionId,
			})) as {
				messages: { role: string; toolName?: string; isError?: boolean; content?: unknown }[];
			};
			const result = transcript.messages.find(
				(message) => message.role === "toolResult" && message.toolName === "bash",
			);
			if (result) {
				assert(!result.isError, "group bash tool failed");
				assert(
					JSON.stringify(result.content).includes(groupMarker),
					"group session did not read the group root marker from its working directory",
				);
				cwdConfirmed = true;
				break;
			}
			await Bun.sleep(250);
		}
		assert(cwdConfirmed, "group session never ran its bash tool");
		assert(!existsSync(join(dirname(projectDir), ".git")), "group root became a Git repository");
		await rpc(socket, "session.dispose", { sessionId: groupSession.sessionId });
		await within(
			rpc(socket, "session.dispose", { sessionId: created.sessionId }),
			10_000,
			"session.dispose",
		);
		await assertOAuthLoginReachesAuthUrl(socket);

		for (const helper of Object.values(customHost.resources.trashHelpers)) {
			assert(existsSync(helper), `trash helper is missing: ${helper}`);
		}
		for (const skill of [
			"spec-graph",
			"asking-user-questions",
			"brainstorming",
			"choosing-a-workflow",
			"importing-a-codebase",
			"reviewing-a-pr",
			"setting-up-a-project",
			"starting-a-new-project",
			"writing-specs",
			"writing-workflow-skills",
		]) {
			assert(
				existsSync(join(customHost.resources.skillsDir, "host", skill, "SKILL.md")),
				`skill file missing: ${skill}`,
			);
		}
		assert(
			existsSync(
				join(customHost.resources.skillsDir, "host", "reviewing-a-pr", "brief-template.html"),
			),
			"reviewing-a-pr's brief template is missing",
		);
		assert(
			existsSync(join(customHost.resources.skillsDir, "host", "SPEC.md")),
			"workflow SPEC is missing",
		);
		assert(
			existsSync(
				join(customHost.resources.skillsDir, "extensions", "web-access", "librarian", "SKILL.md"),
			),
			"web-access's librarian skill is not staged under its owner folder",
		);
		assert(
			existsSync(
				join(
					customHost.resources.skillsDir,
					"extensions",
					"tomato-issue-workflow",
					"tomato-issue-workflow",
					"SKILL.md",
				),
			),
			"Tomato's skill is not staged under its owner folder",
		);
		assert(
			!existsSync(
				join(customHost.resources.skillsDir, "host", "tomato-issue-workflow", "SKILL.md"),
			),
			"Tomato's skill still has a host-owned copy",
		);
		socket.close();
		socket = undefined;
		await customHost.stop();
		customHost = undefined;
	} finally {
		socket?.close();
		await defaultHost?.stop().catch(() => {});
		await customHost?.stop().catch(() => {});
		needsSignIn.stop();
		removeTree(root);
	}
}
