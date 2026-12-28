import { expect, test } from "bun:test";
import { BUILTIN_AGENTS } from "./builtins";
import { type AgentDefinition, parseAgentDefinition } from "./definitions";
import {
	ACCESS_LEVELS,
	type CapabilityProfile,
	type Ceiling,
	childAllowance,
	clampToAllowance,
	definitionProfile,
	deriveTools,
	inferAccess,
	isCapabilityProfile,
	isolationUnavailable,
	PURE_PI_CEILING,
	READ_ONLY_TOOLS,
	resolveProfile,
	rootAllowance,
	scaleBudget,
	writes,
} from "./profile";

const CEILING: Ceiling = { access: "edit", depth: 3, backgroundCommands: true };
const WITHHELD = [
	"Agent",
	"get_subagent_result",
	"answer_subagent",
	"background_command",
	"ask_parent",
	"ask_user",
	"write_plan",
	"clone_repo",
];

function builtin(name: string): AgentDefinition {
	const definition = BUILTIN_AGENTS.find((candidate) => candidate.name === name);
	if (!definition) throw new Error(`Missing builtin ${name}`);
	return definition;
}

function profile(overrides: Partial<CapabilityProfile> = {}): CapabilityProfile {
	return {
		relation: "worker",
		access: "edit",
		ask: "parent",
		spawn: { depth: 2, agents: "all" },
		backgroundCommands: true,
		budget: {},
		...overrides,
	};
}

function effective(result: ReturnType<typeof resolveProfile>): CapabilityProfile {
	if ("refusal" in result) throw new Error(result.refusal);
	return result.effective;
}

function refusal(result: ReturnType<typeof resolveProfile>): string {
	if ("effective" in result) throw new Error("Expected a refusal");
	return result.refusal;
}

test("a top-level chat's allowance is the ceiling, one level down, all set by the settings", () => {
	const allowance = rootAllowance(CEILING);
	expect(allowance).toMatchObject({
		relations: ["worker", "fork"],
		access: "edit",
		ask: "user",
		spawnDepth: 2,
		agents: "all",
		backgroundCommands: true,
	});
	expect(allowance.turns).toBeUndefined();
	expect(new Set(Object.values(allowance.setBy))).toEqual(new Set(["settings"]));
});

test("a child's allowance is its own profile intersected with the ceiling, naming who set each limit", () => {
	const child = profile({
		access: "read-only",
		ask: "none",
		spawn: { depth: 1, agents: ["scout"] },
		backgroundCommands: false,
		budget: { turns: 20 },
	});
	const allowance = childAllowance(child, { ...CEILING, turns: 50 }, 1);
	expect(allowance).toMatchObject({
		access: "read-only",
		ask: "none",
		spawnDepth: 0,
		agents: ["scout"],
		backgroundCommands: false,
		turns: 20,
	});
	expect(allowance.setBy).toMatchObject({
		access: "parent",
		ask: "parent",
		spawn_agents: "parent",
		background_commands: "parent",
		max_turns: "parent",
		relation: "settings",
	});
	const capped = childAllowance(profile({ spawn: { depth: 5, agents: "all" } }), CEILING, 1);
	expect(capped.spawnDepth).toBe(1);
	expect(capped.setBy.spawn_depth).toBe("settings");
	const readOnlyCeiling = childAllowance(profile(), { ...CEILING, access: "read-only" }, 1);
	expect(readOnlyCeiling.access).toBe("read-only");
	expect(readOnlyCeiling.setBy.access).toBe("settings");
});

test("the pure-pi ceiling keeps vanilla behaviour: one level, no background commands", () => {
	expect(rootAllowance(PURE_PI_CEILING)).toMatchObject({
		spawnDepth: 0,
		access: "edit",
		backgroundCommands: false,
	});
	expect(rootAllowance(CEILING)).toMatchObject({ spawnDepth: 2, backgroundCommands: true });
});

test("refusals name the real source of a spawn or background limit", () => {
	const settings = rootAllowance({ access: "edit", depth: 2, backgroundCommands: false });
	const preset = profile({ spawn: { depth: 0, agents: "all" }, backgroundCommands: false });
	expect(refusal(resolveProfile(preset, { spawnDepth: 2 }, settings))).toContain(
		"spawn_depth 2 exceeds this agent's allowance (1, set by the user's settings)",
	);
	expect(refusal(resolveProfile(preset, { backgroundCommands: true }, settings))).toContain(
		"(false, set by the user's settings)",
	);
	const quietParent = childAllowance(
		profile({ spawn: { depth: 1, agents: ["scout"] }, backgroundCommands: false }),
		{ ...CEILING, depth: 4 },
		1,
	);
	expect(refusal(resolveProfile(preset, { spawnDepth: 1 }, quietParent))).toContain(
		"(0, set by your parent)",
	);
	expect(refusal(resolveProfile(preset, { backgroundCommands: true }, quietParent))).toContain(
		"(false, set by your parent)",
	);
});

test("preset defaults above the allowance are clamped silently", () => {
	const allowance = rootAllowance({ access: "read-only", depth: 1, backgroundCommands: false });
	const worker = effective(resolveProfile(definitionProfile(builtin("worker")), {}, allowance));
	expect(worker).toEqual({
		relation: "worker",
		access: "read-only",
		ask: "parent",
		spawn: { depth: 0, agents: ["scout", "researcher", "advisor"] },
		backgroundCommands: false,
		budget: { turns: 80, minutes: 30 },
	});
	const planner = clampToAllowance(definitionProfile(builtin("planner")), allowance);
	expect(planner.spawn).toEqual({ depth: 0, agents: ["scout"] });
});

test("call values may exceed the preset up to the allowance", () => {
	const allowance = rootAllowance(CEILING);
	const scout = effective(
		resolveProfile(
			definitionProfile(builtin("scout")),
			{
				relation: "fork",
				access: "edit",
				spawnDepth: 2,
				spawnAgents: ["scout"],
				backgroundCommands: true,
				maxTurns: 40,
				maxMinutes: 5,
			},
			allowance,
		),
	);
	expect(scout).toEqual({
		relation: "fork",
		access: "edit",
		ask: "none",
		spawn: { depth: 2, agents: ["scout"] },
		backgroundCommands: true,
		budget: { turns: 40, minutes: 5 },
	});
	expect(Object.isFrozen(scout.spawn)).toBe(true);
	expect(Object.isFrozen(scout.budget)).toBe(true);
});

test("call values above the allowance are refused with a do-not-retry message naming who set it", () => {
	const settings = rootAllowance({ access: "read-only", depth: 1, backgroundCommands: false });
	const preset = definitionProfile(builtin("scout"));
	expect(refusal(resolveProfile(preset, { access: "edit" }, settings))).toBe(
		`Refused: access "edit" exceeds this agent's allowance (read-only, set by the user's settings). Do not retry with a higher value; use read-only or do the step yourself.`,
	);
	expect(refusal(resolveProfile(preset, { spawnDepth: 1 }, settings))).toContain(
		"spawn_depth 1 exceeds this agent's allowance (0, set by the user's settings)",
	);
	expect(refusal(resolveProfile(preset, { backgroundCommands: true }, settings))).toContain(
		"background_commands true exceeds",
	);
	const fromParent = childAllowance(
		profile({ access: "read-only", spawn: { depth: 2, agents: ["scout"] }, budget: { turns: 5 } }),
		CEILING,
		1,
	);
	expect(refusal(resolveProfile(preset, { access: "edit" }, fromParent))).toContain(
		"set by your parent",
	);
	expect(refusal(resolveProfile(preset, { spawnAgents: ["worker"] }, fromParent))).toContain(
		'spawn_agents "worker" exceeds this agent\'s allowance (scout, set by your parent)',
	);
	expect(refusal(resolveProfile(preset, { maxTurns: 6 }, fromParent))).toContain(
		"max_turns 6 exceeds this agent's allowance (5, set by your parent)",
	);
	expect("effective" in resolveProfile(preset, { maxTurns: 5 }, fromParent)).toBe(true);
	expect("effective" in resolveProfile(preset, { access: "read-only" }, settings)).toBe(true);
});

test("read-only subagents never get background commands, which would run unguarded shell", () => {
	const allowance = rootAllowance(CEILING);
	expect(
		refusal(
			resolveProfile(definitionProfile(builtin("scout")), { backgroundCommands: true }, allowance),
		),
	).toContain('background_commands true needs access "edit"');
	const scout = effective(resolveProfile(definitionProfile(builtin("scout")), {}, allowance));
	expect(scout.backgroundCommands).toBe(false);
	const worker = effective(
		resolveProfile(definitionProfile(builtin("worker")), { access: "read-only" }, allowance),
	);
	expect(worker.backgroundCommands).toBe(false);
	expect(deriveTools({ ...worker, backgroundCommands: true }, ["read"]).excludeTools).toContain(
		"background_command",
	);
});

test("reserved values are refused as unavailable in this version", () => {
	const allowance = rootAllowance(CEILING);
	const preset = definitionProfile(builtin("worker"));
	expect(refusal(resolveProfile(preset, { relation: "peer" }, allowance))).toBe(
		'Refused: relation "peer" is not available in this version. Do not retry with it; use worker or fork.',
	);
});

test("isolated sits between verify and edit: an isolated ceiling lowers edit presets and refuses edit calls", () => {
	expect(ACCESS_LEVELS).toEqual(["read-only", "verify", "isolated", "edit"]);
	expect(writes("isolated")).toBe(true);
	expect(writes("verify")).toBe(false);
	const worker = definitionProfile(builtin("worker"));
	const open = rootAllowance(CEILING);
	const requested = effective(resolveProfile(worker, { access: "isolated" }, open));
	expect(requested.access).toBe("isolated");
	expect(requested.backgroundCommands).toBe(true);
	const ceiling = rootAllowance({ ...CEILING, access: "isolated" });
	expect(effective(resolveProfile(worker, {}, ceiling)).access).toBe("isolated");
	expect(refusal(resolveProfile(worker, { access: "edit" }, ceiling))).toBe(
		"Refused: access \"edit\" exceeds this agent's allowance (isolated, set by the user's settings). Do not retry with a higher value; use isolated or do the step yourself.",
	);
	const verify = rootAllowance({ ...CEILING, access: "verify" });
	expect(effective(resolveProfile({ ...worker, access: "isolated" }, {}, verify)).access).toBe(
		"verify",
	);
	expect(refusal(resolveProfile(worker, { access: "isolated" }, verify))).toContain(
		'access "isolated" exceeds',
	);
	const child = childAllowance({ ...worker, access: "isolated" }, CEILING, 1);
	expect(child.access).toBe("isolated");
	expect(child.setBy.access).toBe("parent");
	const tools = deriveTools(requested, ["read", "grep"]);
	expect(tools.tools).toEqual(
		expect.arrayContaining(["read", "edit", "write", "bash", "background_command"]),
	);
	expect(isolationUnavailable(open)).toBe(
		'Refused: access "isolated" is not available in this host. Do not retry with it; use "read-only", "verify" or "edit".',
	);
});

test("a list of only + and - entries changes the default tools instead of replacing them", () => {
	expect(inferAccess(["-deploy"])).toBe("edit");
	expect(inferAccess(["+codemode", "-write"])).toBe("edit");
	expect(inferAccess(["-edit", "-write", "-bash"])).toBe("read-only");
	expect(inferAccess(["-bash", "-edit", "-write", "+powershell"])).toBe("edit");
	expect(deriveTools(profile(), ["-deploy"]).tools).toEqual(["-deploy"]);
	expect(deriveTools(profile({ access: "read-only" }), ["-grep"]).tools).not.toContain("grep");
	expect(deriveTools(profile({ access: "read-only" }), ["-grep"]).tools).toContain("read");
});

test("a definition without access infers it from its tools; spawn, background and relation default off", () => {
	expect(inferAccess(undefined)).toBe("edit");
	expect(inferAccess(["read", "grep"])).toBe("read-only");
	for (const tool of ["edit", "write", "bash", "powershell"]) {
		expect(inferAccess(["read", tool])).toBe("edit");
	}
	const legacy = parseAgentDefinition(
		"---\nname: legacy\ndescription: Old\ntools: read, ls\nmax_turns: 7\n---\nBody",
		"personal",
	);
	if (!legacy) throw new Error("Expected a definition");
	expect(definitionProfile(legacy)).toEqual({
		relation: "worker",
		access: "read-only",
		ask: "none",
		spawn: { depth: 0, agents: "all" },
		backgroundCommands: false,
		budget: { turns: 7 },
	});
});

test("built-in presets carry their capability profiles", () => {
	const summary = (name: string) => {
		const preset = definitionProfile(builtin(name));
		return [
			preset.access,
			preset.ask,
			preset.spawn.depth,
			preset.spawn.agents,
			preset.backgroundCommands,
		];
	};
	expect(summary("scout")).toEqual(["read-only", "none", 0, "all", false]);
	expect(summary("planner")).toEqual(["read-only", "parent", 1, ["scout"], false]);
	expect(summary("reviewer")).toEqual(["verify", "none", 1, ["scout"], false]);
	expect(summary("worker")).toEqual([
		"edit",
		"parent",
		1,
		["scout", "researcher", "advisor"],
		true,
	]);
	expect(summary("advisor")).toEqual(["read-only", "none", 0, "all", false]);
	expect(summary("researcher")).toEqual(["read-only", "none", 0, "all", false]);
	const budget = (name: string) => definitionProfile(builtin(name)).budget;
	expect(budget("scout")).toEqual({ turns: 30, minutes: 10 });
	expect(budget("planner")).toEqual({ turns: 40, minutes: 15 });
	expect(budget("worker")).toEqual({ turns: 80, minutes: 30 });
	expect(budget("reviewer")).toEqual({ turns: 40, minutes: 15 });
	expect(budget("advisor")).toEqual({ turns: 6, minutes: 5 });
	expect(budget("researcher")).toEqual({ turns: 30, minutes: 10 });
	expect(definitionProfile(builtin("advisor")).relation).toBe("fork");
	expect(builtin("advisor").maxPerRequest).toBe(3);
});

test("relation auto forks from a top-level chat and starts a worker below it", () => {
	const planner = builtin("planner");
	expect(definitionProfile(planner).relation).toBe("fork");
	expect(definitionProfile(planner, 0).relation).toBe("fork");
	expect(definitionProfile(planner, 1).relation).toBe("worker");
	expect(definitionProfile({ ...planner, relations: ["worker"] }, 0).relation).toBe("worker");
});

test("a definition's relations refuse a call outside them before any child exists", () => {
	const reviewer = builtin("reviewer");
	const allowance = rootAllowance(CEILING);
	const limits = { name: reviewer.name, relations: reviewer.relations ?? [] };
	const message = refusal(
		resolveProfile(definitionProfile(reviewer), { relation: "fork" }, allowance, limits),
	);
	expect(message).toBe(
		'Refused: relation "fork" is not available for "reviewer" (it allows only "worker"; a worker starts with a clean context). Do not retry with relation "fork"; leave relation out or use "worker".',
	);
	expect(
		effective(
			resolveProfile(definitionProfile(reviewer), { relation: "worker" }, allowance, limits),
		).relation,
	).toBe("worker");
});

test("verify sits between read-only and edit: lowered by a read-only ceiling, refused above it", () => {
	const reviewer = definitionProfile(builtin("reviewer"));
	const readOnly = rootAllowance({ ...CEILING, access: "read-only" });
	expect(effective(resolveProfile(reviewer, {}, readOnly)).access).toBe("read-only");
	expect(refusal(resolveProfile(reviewer, { access: "verify" }, readOnly))).toContain(
		'access "verify" exceeds',
	);
	const verify = rootAllowance({ ...CEILING, access: "verify" });
	expect(effective(resolveProfile(reviewer, {}, verify)).access).toBe("verify");
	expect(refusal(resolveProfile(reviewer, { access: "edit" }, verify))).toContain(
		"Refused: access \"edit\" exceeds this agent's allowance (verify, set by the user's settings)",
	);
	const worker = definitionProfile(builtin("worker"));
	expect(effective(resolveProfile(worker, {}, verify))).toMatchObject({
		access: "verify",
		backgroundCommands: false,
	});
	expect(deriveTools(reviewer, builtin("reviewer").tools, { guardedBash: true }).tools).toContain(
		"bash",
	);
	expect(deriveTools(reviewer, builtin("reviewer").tools).tools).not.toContain("bash");
});

test("thoroughness halves or doubles the preset budget; the allowance still clamps it", () => {
	const scout = definitionProfile(builtin("scout"));
	expect(scaleBudget(scout, "quick").budget).toEqual({ turns: 15, minutes: 5 });
	expect(scaleBudget(scout, "medium")).toBe(scout);
	expect(scaleBudget(scout, "very thorough").budget).toEqual({ turns: 60, minutes: 20 });
	const capped = rootAllowance({ ...CEILING, turns: 40 });
	expect(effective(resolveProfile(scaleBudget(scout, "very thorough"), {}, capped)).budget).toEqual(
		{ turns: 40, minutes: 20 },
	);
	expect(
		effective(resolveProfile(scaleBudget(scout, "quick"), { maxTurns: 25 }, capped)).budget.turns,
	).toBe(25);
});

test("read-only keeps only known read tools, failing closed on unknown and mutating ones", () => {
	const readOnly = profile({
		access: "read-only",
		ask: "none",
		spawn: { depth: 0, agents: "all" },
	});
	expect(deriveTools(readOnly, ["read"]).tools).toEqual(["read"]);
	const listed = deriveTools(readOnly, [
		"read",
		"edit",
		"bash",
		"custom_tool",
		"web_search",
		"+write",
	]);
	expect(listed.tools).toEqual(["read", "web_search"]);
	expect(deriveTools(readOnly, ["read", "bash"], { guardedBash: true }).tools).toEqual([
		"read",
		"bash",
	]);
	expect(
		deriveTools(readOnly, ["read", "custom_tool"], { readOnlyTools: ["custom_tool"] }).tools,
	).toEqual(["read", "custom_tool"]);
	expect(deriveTools(readOnly, undefined, { guardedBash: true }).tools).toEqual([
		...READ_ONLY_TOOLS,
		"bash",
	]);
	expect(listed.excludeTools).toEqual(WITHHELD);
});

test("write_plan and clone_repo are granted at any access only to a definition that lists them", () => {
	const readOnly = profile({
		access: "read-only",
		ask: "none",
		spawn: { depth: 0, agents: "all" },
	});
	expect(deriveTools(readOnly, ["read", "write_plan"]).tools).toEqual(["read", "write_plan"]);
	expect(deriveTools(readOnly, ["read", "clone_repo"]).excludeTools).not.toContain("clone_repo");
	expect(deriveTools(readOnly, undefined).tools).not.toContain("write_plan");
	expect(deriveTools(readOnly, undefined).excludeTools).toContain("write_plan");
	const edit = profile({
		ask: "none",
		spawn: { depth: 0, agents: "all" },
		backgroundCommands: false,
	});
	expect(deriveTools(edit, undefined).excludeTools).toEqual(WITHHELD);
	expect(deriveTools(edit, ["read", "write_plan"]).tools).toContain("write_plan");
});

test("edit adds the editing tools; spawn and background tools follow the profile, never unconditionally", () => {
	const quiet = profile({
		ask: "none",
		spawn: { depth: 0, agents: "all" },
		backgroundCommands: false,
	});
	expect(deriveTools(quiet, ["read", "grep"])).toEqual({
		tools: ["read", "grep", "edit", "write", "bash"],
		excludeTools: WITHHELD,
	});
	expect(deriveTools(quiet, undefined)).toEqual({ excludeTools: WITHHELD });
	const spawning = profile({ spawn: { depth: 1, agents: "all" }, backgroundCommands: false });
	expect(deriveTools(spawning, ["read"])).toEqual({
		tools: [
			"read",
			"edit",
			"write",
			"bash",
			"Agent",
			"get_subagent_result",
			"answer_subagent",
			"ask_parent",
		],
		excludeTools: ["background_command", "ask_user", "write_plan", "clone_repo"],
	});
	expect(deriveTools(profile(), undefined)).toEqual({
		excludeTools: ["ask_user", "write_plan", "clone_repo"],
	});
	expect(deriveTools(quiet, ["read", "Agent"], { keepBase: true }).tools).toEqual(["read"]);
});

test("a child asks through exactly the tool its ask names; ask none gets neither", () => {
	const read = (ask: CapabilityProfile["ask"]) =>
		deriveTools(profile({ access: "read-only", ask, spawn: { depth: 0, agents: "all" } }), [
			"read",
		]);
	expect(read("parent").tools).toEqual(["read", "ask_parent"]);
	expect(read("parent").excludeTools).toContain("ask_user");
	expect(read("user").tools).toEqual(["read", "ask_user"]);
	expect(read("user").excludeTools).toContain("ask_parent");
	expect(read("none").tools).toEqual(["read"]);
	expect(read("none").excludeTools).toEqual(expect.arrayContaining(["ask_parent", "ask_user"]));
});

test("the opaque child record is validated before it is trusted", () => {
	expect(isCapabilityProfile(definitionProfile(builtin("scout")))).toBe(true);
	expect(isCapabilityProfile(undefined)).toBe(false);
	expect(isCapabilityProfile({ ...profile(), access: "isolated" })).toBe(true);
	expect(isCapabilityProfile({ ...profile(), access: "sandbox" })).toBe(false);
	expect(isCapabilityProfile({ ...profile(), spawn: { depth: "1", agents: "all" } })).toBe(false);
});
