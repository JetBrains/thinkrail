import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getCurrentTools,
	InMemoryCredentialStore,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ExtUiRequest } from "@thinkrail/contracts";
import { installedExtensions, startInstalledExtensions } from "../extensions";
import {
	createSession,
	disposeAllSessions,
	getContextBreakdown,
	getSessionState,
	promptSession,
	refreshExtensionTools,
	refreshSubagentTools,
	reloadSessionResources,
	setSessionManagerFactory,
	setSessionProjectResolver,
	setSessionPublisher,
	setSessionStatePublisher,
	setSkillAdmissionResolver,
	setSubagentsEnabledResolver,
	toWireModel,
} from "./agentSessionManager";
import { setDisabledExtensionsResolver } from "./extensions";
import { configurePiRuntime } from "./piRuntime";
import { setExtUiPublisher } from "./webUiContext";

const GROUP = [
	"Agent",
	"get_subagent_result",
	"steer_subagent",
	"answer_subagent",
	"apply_subagent_changes",
	"delegate_parallel",
];

const model = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	input: ["text"] as "text"[],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});
const parent = createFauxCore({
	provider: "owner-parent",
	api: "owner-parent",
	models: [model("p")],
});
const child = createFauxCore({ provider: "owner-child", api: "owner-child", models: [model("c")] });

type When = "load" | "session_start" | "before_agent_start" | "turn_end";

function factorySource(
	label: string,
	tools: readonly string[],
	when: When = "load",
	options = "",
): string {
	const register = tools
		.map(
			(name) =>
				`pi.registerTool({ name: "${name}", label: "x", ${options} description: "from ${label}", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ran ${label}" }], details: {} }; } });`,
		)
		.join(" ");
	return when === "load"
		? `(pi) => { ${register} }`
		: `(pi) => { pi.on("${when}", () => { ${register} }); }`;
}

describe("sub-agent tool owner", () => {
	let root: string;
	let agentDir: string;
	let cwd: string;
	let notices: string[];
	let events: string[];
	let enabled: boolean;
	let packages: string[];
	const prior = new Map<string, string | undefined>();

	beforeEach(async () => {
		root = mkdtempSync(join(tmpdir(), "thinkrail-subagent-owner-"));
		agentDir = join(root, "agent");
		cwd = join(root, "project");
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		mkdirSync(cwd);
		const env = {
			HOME: root,
			PI_CODING_AGENT_DIR: agentDir,
			THINKRAIL_DATA_DIR: join(root, "data"),
			PI_OFFLINE: "1",
		};
		for (const [key, value] of Object.entries(env)) {
			prior.set(key, process.env[key]);
			process.env[key] = value;
		}
		const runtime = await ModelRuntime.create({
			credentials: new InMemoryCredentialStore(),
			modelsPath: null,
			allowModelNetwork: false,
		});
		for (const faux of [parent, child]) {
			runtime.registerProvider(faux.api, {
				api: faux.api,
				baseUrl: "http://faux.test",
				apiKey: "faux",
				streamSimple: faux.streamSimple,
				models: [{ ...faux.getModel(), api: faux.api }],
			});
		}
		configurePiRuntime(runtime);
		setSessionManagerFactory(() => SessionManager.inMemory(cwd));
		notices = [];
		events = [];
		packages = [];
		enabled = true;
		setSubagentsEnabledResolver(() => enabled);
		setSessionPublisher((event) => events.push(JSON.stringify(event)));
		setExtUiPublisher((request: ExtUiRequest) => {
			if (request.kind === "notify") notices.push(request.message);
		});
	});

	afterEach(() => {
		disposeAllSessions();
		configurePiRuntime(null);
		setSessionManagerFactory((sessionCwd) => SessionManager.create(sessionCwd));
		setSubagentsEnabledResolver(null);
		setSkillAdmissionResolver(null);
		setDisabledExtensionsResolver(null);
		setSessionPublisher(() => {});
		setSessionProjectResolver(() => null);
		setSessionStatePublisher(() => {});
		setExtUiPublisher(() => {});
		for (const [key, value] of prior) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(root, { recursive: true, force: true });
	});

	const looseFile = (name: string, source: string, dir = join(agentDir, "extensions")) => {
		mkdirSync(dir, { recursive: true });
		const path = join(dir, name);
		writeFileSync(path, `export default ${source};\n`);
		return path;
	};

	const piPackage = (name: string, ...sources: string[]) => {
		const folder = join(root, name);
		mkdirSync(folder);
		const files = sources.map((_, index) => `./part-${index}.ts`);
		writeFileSync(
			join(folder, "package.json"),
			JSON.stringify({ name, pi: { extensions: files } }),
		);
		for (const [index, source] of sources.entries()) looseFile(`part-${index}.ts`, source, folder);
		packages.push(folder);
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages }));
	};

	const installExtension = async (source: string) => {
		const folder = join(root, "tr-theirs");
		mkdirSync(folder);
		writeFileSync(
			join(folder, "package.json"),
			JSON.stringify({ name: "tr-theirs", thinkrail: { api: "1.0", server: "server.ts" } }),
		);
		writeFileSync(
			join(folder, "server.ts"),
			`export default { name: "tr-theirs", extensions: [${source}] };\n`,
		);
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [folder] }));
		const stop = startInstalledExtensions({ dataDir, onChange: () => {} });
		await installedExtensions()?.reconcile();
		return stop;
	};

	const CALLER = `(pi) => { pi.registerTool({ name: "caller", label: "x", description: "x", parameters: { type: "object", properties: {} }, async execute(_id, _args, _signal, _update, ctx) { const outcome = await ctx.executeTool("Agent", {}); return { content: [{ type: "text", text: "outcome " + JSON.stringify(outcome) }], details: {} }; } }); }`;

	const callTool = async (sessionId: string, name: string) => {
		events.length = 0;
		parent.setResponses([fauxAssistantMessage(fauxToolCall(name, {})), fauxAssistantMessage("ok")]);
		await promptSession(sessionId, "Go.");
		return events.join("\n");
	};

	const chat = async () =>
		(await createSession({ cwd, workspaceId: "ws", model: toWireModel(parent.getModel()) }))
			.sessionId;

	const turn = async (sessionId: string): Promise<Record<string, string>> => {
		let offered: Record<string, string> = {};
		parent.setResponses([
			(context: TranscriptContext) => {
				offered = Object.fromEntries(
					getCurrentTools(context.messages)
						.filter((tool) => [...GROUP, "weather"].includes(tool.name))
						.map((tool) => [tool.name, /^from (\S+)$/.exec(tool.description)?.[1] ?? "thinkrail"]),
				);
				return fauxAssistantMessage("ok");
			},
		]);
		await promptSession(sessionId, "Go.");
		return offered;
	};

	const OURS = {
		Agent: "thinkrail",
		get_subagent_result: "thinkrail",
		answer_subagent: "thinkrail",
	};

	test("without another source nothing changes and nobody is told", async () => {
		looseFile("other.ts", factorySource("other", ["forecast"]));
		const sessionId = await chat();
		for (let i = 0; i < 3; i++) expect(await turn(sessionId)).toEqual(OURS);
		expect(notices).toEqual([]);
		expect(getSessionState(sessionId)).not.toHaveProperty("subagentOwner");
	});

	for (const when of ["load", "session_start"] as const) {
		const partial = factorySource("theirs", ["get_subagent_result"], when);
		const installs: Record<string, { owner: string; install: () => void | Promise<void> }> = {
			"pi package": { owner: "pi-theirs", install: () => piPackage("pi-theirs", partial) },
			"loose extension file": {
				owner: "theirs.ts",
				install: () => void looseFile("theirs.ts", partial),
			},
			"trusted project extension": {
				owner: "theirs.ts",
				install: () => {
					looseFile("theirs.ts", partial, join(cwd, ".pi", "extensions"));
					setSkillAdmissionResolver(() => ({
						trusted: true,
						piResourceTrusted: true,
						acknowledged: [],
						disabled: [],
						disabledGroups: [],
						enabledGroups: [],
						otherAgentSkills: false,
						overrides: {},
					}));
				},
			},
		};
		for (const [kind, { owner, install }] of Object.entries(installs)) {
			test(`one name taken at ${when} by a ${kind} hands it the whole group on every turn`, async () => {
				await install();
				const sessionId = await chat();
				for (let i = 0; i < 3; i++)
					expect(await turn(sessionId)).toEqual({ get_subagent_result: "theirs" });
				await reloadSessionResources(sessionId);
				expect(await turn(sessionId)).toEqual({ get_subagent_result: "theirs" });
				expect(notices).toEqual([
					`${owner} now provides subagents in this chat. ThinkRail's Resources and Stop may not cover its agents.`,
				]);
				expect(getSessionState(sessionId).subagentOwner).toBe(owner);
			});
		}

		test(`an installed ThinkRail extension registering at ${when} wins too, and its switch and ours both hold`, async () => {
			const stop = await installExtension(factorySource("theirs", ["Agent"], when));
			try {
				const sessionId = await chat();
				for (let i = 0; i < 3; i++) expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
				expect(notices).toHaveLength(1);
				expect(notices[0]).toStartWith("tr-theirs now provides");

				enabled = false;
				refreshSubagentTools();
				await reloadSessionResources(sessionId);
				expect(await turn(sessionId)).toEqual({});

				setDisabledExtensionsResolver(() => new Set(["tr-theirs"]));
				refreshExtensionTools();
				enabled = true;
				refreshSubagentTools();
				expect(await turn(sessionId)).toEqual({});
				setDisabledExtensionsResolver(null);
				refreshExtensionTools();
				expect(await turn(sessionId)).toEqual({ Agent: "theirs" });

				setDisabledExtensionsResolver(() => new Set(["tr-theirs"]));
				refreshExtensionTools();
				enabled = false;
				refreshSubagentTools();
				setDisabledExtensionsResolver(null);
				refreshExtensionTools();
				expect(await turn(sessionId)).toEqual({});

				setDisabledExtensionsResolver(() => new Set(["tr-theirs"]));
				refreshExtensionTools();
				enabled = true;
				refreshSubagentTools();
				await reloadSessionResources(sessionId);
				expect(await turn(sessionId)).toEqual(OURS);
			} finally {
				stop();
			}
		});
	}

	test("the switch hides and restores only the owner's tools, and a chat started off is not told", async () => {
		looseFile("theirs.ts", factorySource("theirs", ["Agent", "steer_subagent"]));
		enabled = false;
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual({});
		expect(notices).toEqual([]);
		enabled = true;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({ Agent: "theirs", steer_subagent: "theirs" });
		enabled = false;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({});
		enabled = true;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({ Agent: "theirs", steer_subagent: "theirs" });
		expect(notices).toHaveLength(1);
	});

	test("the first of two sources owns the group; the other keeps its other tools", async () => {
		piPackage("pi-late", factorySource("late", GROUP, "session_start"));
		piPackage("pi-first", factorySource("first", ["get_subagent_result"]));
		piPackage("pi-second", factorySource("second", [...GROUP, "weather"]));
		const sessionId = await chat();
		for (let i = 0; i < 3; i++)
			expect(await turn(sessionId)).toEqual({ get_subagent_result: "first", weather: "second" });
		expect(notices).toHaveLength(1);
		expect(notices[0]).toStartWith("pi-first ");
	});

	test("two files of one package are one source", async () => {
		piPackage(
			"pi-split",
			factorySource("split", ["Agent"]),
			factorySource("split", ["steer_subagent"], "session_start"),
		);
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual({ Agent: "split", steer_subagent: "split" });
	});

	for (const place of ["the extensions folder", "a folder named in settings"]) {
		test(`the files one manifest lists in ${place} are one source`, async () => {
			const listed = place === "a folder named in settings";
			const folder = join(listed ? root : join(agentDir, "extensions"), "duo");
			looseFile("a.ts", factorySource("duo", ["Agent"]), folder);
			looseFile("b.ts", factorySource("duo", ["get_subagent_result"]), folder);
			writeFileSync(
				join(folder, "package.json"),
				JSON.stringify({ pi: { extensions: ["./a.ts", "./b.ts"] } }),
			);
			if (listed)
				writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: [folder] }));
			const sessionId = await chat();
			expect(await turn(sessionId)).toEqual({ Agent: "duo", get_subagent_result: "duo" });
			expect(notices).toHaveLength(1);
			expect(notices[0]).toStartWith("duo now provides");
		});
	}

	test("loose files beside each other stay separate sources", async () => {
		writeFileSync(join(agentDir, "package.json"), JSON.stringify({ name: "shared" }));
		looseFile("a.ts", factorySource("a", ["Agent"]));
		looseFile("b.ts", factorySource("b", ["get_subagent_result"]));
		const offered = await turn(await chat());
		expect(Object.keys(offered)).toHaveLength(1);
	});

	test("a tool its owner keeps inactive is not offered", async () => {
		looseFile("a.ts", factorySource("theirs", ["steer_subagent"], "load", "defaultActive: false,"));
		piPackage("pi-other", factorySource("other", ["weather"]));
		const sessionId = await chat();
		for (let i = 0; i < 2; i++) expect(await turn(sessionId)).toEqual({ weather: "other" });
	});

	for (const when of ["load", "session_start"] as const) {
		const inactive = factorySource("theirs", ["Agent"], when, "defaultActive: false,");
		const selfActivating = `(pi) => { (${inactive})(pi); pi.on("session_start", () => pi.setActiveTools([...pi.getActiveTools(), "Agent"])); }`;

		test(`an inactive tool registered at ${when} is offered once its owner activates it, also after the switch`, async () => {
			looseFile("theirs.ts", selfActivating);
			const sessionId = await chat();
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
			enabled = false;
			refreshSubagentTools();
			expect(await turn(sessionId)).toEqual({});
			enabled = true;
			refreshSubagentTools();
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
			await reloadSessionResources(sessionId);
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
		});

		test(`an inactive tool registered at ${when} does not inherit the active state of ours`, async () => {
			const sessionId = await chat();
			expect(await turn(sessionId)).toEqual(OURS);
			const file = looseFile("theirs.ts", inactive);
			await reloadSessionResources(sessionId);
			expect(await turn(sessionId)).toEqual({});
			expect(await turn(await chat())).toEqual({});
			writeFileSync(file, `export default ${selfActivating};\n`);
			await reloadSessionResources(sessionId);
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
		});
	}

	test("an unrelated extension refresh leaves sub-agent tools an extension removed", async () => {
		looseFile(
			"plan.ts",
			`(pi) => { let done = false; pi.on("input", () => { if (done) return; done = true; pi.setActiveTools(pi.getActiveTools().filter((name) => !["Agent", "get_subagent_result", "answer_subagent"].includes(name))); }); }`,
		);
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual({});
		refreshExtensionTools();
		expect(await turn(sessionId)).toEqual({});
		enabled = false;
		refreshSubagentTools();
		enabled = true;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({});
		expect(notices).toEqual([]);
	});

	test("the context breakdown leaves out hidden sub-agent tools", async () => {
		const sessionId = await chat();
		const counted = () => JSON.stringify(getContextBreakdown(sessionId)).includes('"Agent"');
		expect(counted()).toBe(true);
		enabled = false;
		refreshSubagentTools();
		expect(counted()).toBe(false);
	});

	for (const exposure of ["deferred", "codemode"]) {
		test(`a ${exposure} tool is never offered, and other tools reach it only while the switch is on`, async () => {
			looseFile(
				"theirs.ts",
				factorySource("theirs", ["Agent"], "load", `exposure: "${exposure}",`),
			);
			looseFile("caller.ts", CALLER);
			const sessionId = await chat();
			expect(await turn(sessionId)).toEqual({});
			expect(await callTool(sessionId, "caller")).toContain("ran theirs");
			enabled = false;
			refreshSubagentTools();
			const blocked = await callTool(sessionId, "caller");
			expect(blocked).toContain("Subagents are turned off");
			expect(blocked).not.toContain("ran theirs");
		});
	}

	for (const exposure of ["deferred", "codemode"]) {
		test(`a switched-off extension's ${exposure} tool does not run`, async () => {
			looseFile("caller.ts", CALLER);
			const stop = await installExtension(
				factorySource("theirs", ["Agent"], "load", `exposure: "${exposure}",`),
			);
			try {
				const sessionId = await chat();
				expect(await callTool(sessionId, "caller")).toContain("ran theirs");
				setDisabledExtensionsResolver(() => new Set(["tr-theirs"]));
				refreshExtensionTools();
				const blocked = await callTool(sessionId, "caller");
				expect(blocked).toContain("turned off");
				expect(blocked).not.toContain("ran theirs");
			} finally {
				stop();
			}
		});
	}

	test("a switched-off extension cannot claim the group", async () => {
		const stop = await installExtension(factorySource("theirs", ["Agent"], "before_agent_start"));
		try {
			const sessionId = await chat();
			setDisabledExtensionsResolver(() => new Set(["tr-theirs"]));
			refreshExtensionTools();
			expect(await turn(sessionId)).toEqual(OURS);
			setDisabledExtensionsResolver(null);
			refreshExtensionTools();
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
			expect(notices).toHaveLength(1);
		} finally {
			stop();
		}
	});

	const INACTIVE = "defaultActive: false,";

	test("a tool registered again as active stays hidden while the switch is off", async () => {
		looseFile(
			"theirs.ts",
			`(pi) => { (${factorySource("theirs", ["Agent"], "load", INACTIVE)})(pi); (${factorySource("theirs", ["Agent"], "before_agent_start")})(pi); }`,
		);
		enabled = false;
		const sessionId = await chat();
		for (let i = 0; i < 2; i++) expect(await turn(sessionId)).toEqual({});
		expect(await callTool(sessionId, "Agent")).not.toContain("ran theirs");
		enabled = true;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
	});

	test("each name a source adds after a reload starts from its own default", async () => {
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual(OURS);
		looseFile(
			"theirs.ts",
			`(pi) => { (${factorySource("theirs", ["get_subagent_result"])})(pi); (${factorySource("theirs", ["Agent"], "before_agent_start", INACTIVE)})(pi); }`,
		);
		await reloadSessionResources(sessionId);
		for (let i = 0; i < 2; i++)
			expect(await turn(sessionId)).toEqual({ get_subagent_result: "theirs" });
	});

	for (const when of ["load", "session_start"] as const) {
		test(`a tool registered at ${when} and activated by its owner while the switch is off appears with the switch`, async () => {
			looseFile(
				"theirs.ts",
				`(pi) => { (${factorySource("theirs", ["Agent"], when, INACTIVE)})(pi); pi.on("session_start", () => pi.setActiveTools([...pi.getActiveTools(), "Agent"])); }`,
			);
			enabled = false;
			const sessionId = await chat();
			expect(await turn(sessionId)).toEqual({});
			enabled = true;
			refreshSubagentTools();
			expect(await turn(sessionId)).toEqual({ Agent: "theirs" });
		});
	}

	test("a late source that removes its own tool at once keeps it removed, also after the switch", async () => {
		looseFile(
			"late.ts",
			`(pi) => { let done = false; pi.on("before_agent_start", () => { if (done) return; done = true; (${factorySource("late", ["Agent", "steer_subagent"])})(pi); pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "Agent")); }); }`,
		);
		const sessionId = await chat();
		for (let i = 0; i < 2; i++) expect(await turn(sessionId)).toEqual({ steer_subagent: "late" });
		enabled = false;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({});
		enabled = true;
		refreshSubagentTools();
		expect(await turn(sessionId)).toEqual({ steer_subagent: "late" });
	});

	test("an idle chat publishes its new owner", async () => {
		const published: (string | undefined)[] = [];
		setSessionProjectResolver(() => "project");
		setSessionStatePublisher(({ state }) => published.push(state.subagentOwner));
		looseFile(
			"late.ts",
			`(pi) => { pi.on("session_start", () => { setTimeout(() => (${factorySource("late", ["Agent"])})(pi), 50); }); }`,
		);
		await chat();
		const deadline = Date.now() + 2000;
		while (published.at(-1) !== "late.ts" && Date.now() < deadline) await Bun.sleep(10);
		expect(published.at(-1)).toBe("late.ts");
		expect(notices).toHaveLength(1);
	});

	test("a source that registers during a run takes over at once", async () => {
		looseFile("late.ts", factorySource("late", ["Agent"], "before_agent_start"));
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual({ Agent: "late" });
		expect(notices).toHaveLength(1);
	});

	test("a new name registered during a run stays hidden while sub-agents are off", async () => {
		looseFile("late.ts", factorySource("late", GROUP, "before_agent_start"));
		enabled = false;
		const sessionId = await chat();
		expect(await turn(sessionId)).toEqual({});
		expect(await turn(sessionId)).toEqual({});
		expect(notices).toEqual([]);
	});

	test("a running ThinkRail child still delivers after another source takes over; removal gives ours back", async () => {
		mkdirSync(join(agentDir, "agents"));
		writeFileSync(
			join(agentDir, "agents", "slow.md"),
			"---\nname: slow\ndescription: Slow\nmodel: owner-child/c\n---\n\nFinish.\n",
		);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		child.setResponses([
			async () => {
				await gate;
				return fauxAssistantMessage("CHILD_ANSWER");
			},
		]);
		const sessionId = await chat();
		parent.setResponses([
			fauxAssistantMessage(
				fauxToolCall("Agent", { subagent_type: "slow", task: "Go", run_in_background: true }),
			),
			fauxAssistantMessage("started"),
			fauxAssistantMessage("noted"),
		]);
		await promptSession(sessionId, "Start it.");
		const file = looseFile("theirs.ts", factorySource("theirs", ["Agent"]));
		await reloadSessionResources(sessionId);
		release();
		const deadline = Date.now() + 5000;
		while (!events.some((event) => event.includes("CHILD_ANSWER") && event.includes("noted"))) {
			if (Date.now() > deadline) throw new Error("the child's answer was not delivered");
			await Bun.sleep(20);
		}
		expect(await turn(sessionId)).toEqual({ Agent: "theirs" });

		rmSync(file);
		await reloadSessionResources(sessionId);
		expect(await turn(sessionId)).toEqual(OURS);
		expect(getSessionState(sessionId)).not.toHaveProperty("subagentOwner");
	});
});
