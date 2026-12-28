import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { type InlineExtension, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createDelegationService, DelegationError } from "../index";

const PARENT = "parent";
const spec = {
	parent: PARENT,
	visibility: "hidden" as const,
	info: { createdBy: "test" },
	session: { systemPrompt: "You are a test child.", tools: [] as string[] },
};

let root: string;
let runtime: ModelRuntime;
let priorAgentDir: string | undefined;

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "pi-delegation-shutdown-"));
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
});

afterAll(() => {
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	rmSync(root, { recursive: true, force: true });
});

function serviceWith(extension: InlineExtension, isLive = () => true) {
	return createDelegationService({
		resolveParent: () =>
			isLive() ? { cwd: root, model: undefined, thinkingLevel: "off" } : undefined,
		delegationRoot: root,
		modelRuntime: runtime,
		childBaseExtensionFactories: [extension],
	});
}

test("every child gets exactly one session_shutdown, however its disposal is reached", async () => {
	const shutdowns: string[] = [];
	const service = serviceWith((pi) => {
		pi.on("session_shutdown", (_event, ctx) => {
			shutdowns.push(ctx.sessionManager.getSessionId());
		});
	});
	const first = await service.createChild(spec);
	const second = await service.createChild(spec);
	await Promise.all([first.dispose(), first.dispose()]);
	expect(shutdowns).toEqual([first.sessionId]);
	await service.disposeChildrenOf(PARENT);
	await second.dispose();
	expect(shutdowns).toEqual([first.sessionId, second.sessionId]);
});

test("a child whose parent closes during preparation is shut down once and never registered", async () => {
	let live = true;
	let shutdowns = 0;
	const service = serviceWith(
		(pi) => {
			live = false;
			pi.on("session_shutdown", () => {
				shutdowns++;
			});
		},
		() => live,
	);
	await expect(service.createChild(spec)).rejects.toBeInstanceOf(DelegationError);
	expect(shutdowns).toBe(1);
	expect(service.childrenOf(PARENT)).toEqual([]);
});

test("a session_shutdown handler that never settles cannot block teardown", async () => {
	const service = serviceWith((pi) => {
		pi.on("session_shutdown", () => new Promise<void>(() => {}));
	});
	const child = await service.createChild(spec);
	await child.dispose();
	expect(service.findChild(child.sessionId)).toBeUndefined();
});
