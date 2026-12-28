import type { AgentDefinition } from "./definitions";
import type { TreeBudget } from "./ledger";

export type Relation = "worker" | "fork";
export type RelationSetting = Relation | "auto";
export type Access = "read-only" | "verify" | "isolated" | "edit";
export type Ask = "none" | "parent" | "user";
export type AgentNames = "all" | readonly string[];

export interface CapabilityProfile {
	readonly relation: Relation;
	readonly access: Access;
	readonly ask: Ask;
	readonly spawn: { readonly depth: number; readonly agents: AgentNames };
	readonly backgroundCommands: boolean;
	readonly budget: { readonly turns?: number; readonly minutes?: number };
}

export interface Ceiling {
	access: Access;
	depth: number;
	backgroundCommands: boolean;
	/** Whether a chat may start peer chats (`relation: "peer"`); absent = off. */
	peers?: boolean;
	ask?: Ask;
	turns?: number;
	minutes?: number;
	tree?: TreeBudget;
}

/** A child's frozen profile: its effective capabilities plus where it sits and which budget it spends. */
export type NodeProfile = CapabilityProfile & {
	readonly depth: number;
	readonly ledgerId?: string;
	readonly checks?: readonly string[];
	/** A parallel part's globs: its edit and write stay inside them. */
	readonly owns?: readonly string[];
};

export type AllowanceField =
	| "relation"
	| "access"
	| "ask"
	| "spawn_depth"
	| "spawn_agents"
	| "background_commands"
	| "max_turns"
	| "max_minutes";

export type AllowanceSource = "parent" | "settings";

export interface Allowance {
	readonly relations: readonly Relation[];
	readonly access: Access;
	readonly ask: Ask;
	readonly spawnDepth: number;
	readonly agents: AgentNames;
	readonly backgroundCommands: boolean;
	readonly turns?: number;
	readonly minutes?: number;
	readonly setBy: Readonly<Record<AllowanceField, AllowanceSource>>;
}

export interface ProfileRequest {
	relation?: string;
	access?: string;
	spawnDepth?: number;
	spawnAgents?: readonly string[];
	backgroundCommands?: boolean;
	maxTurns?: number;
	maxMinutes?: number;
}

export const RELATIONS: readonly Relation[] = ["worker", "fork"];
export const ACCESS_LEVELS: readonly Access[] = ["read-only", "verify", "isolated", "edit"];
export const ASK_LEVELS: readonly Ask[] = ["none", "parent", "user"];
const RESERVED_RELATIONS = ["peer"];

export const PURE_PI_CEILING: Readonly<Ceiling> = Object.freeze({
	access: "edit",
	depth: 1,
	backgroundCommands: false,
});

export const SUBAGENT_TOOLS = ["Agent", "get_subagent_result"] as const;
export const ANSWER_SUBAGENT_TOOL = "answer_subagent";
export const ASK_TOOLS: Readonly<Record<Exclude<Ask, "none">, string>> = {
	parent: "ask_parent",
	user: "ask_user",
};
export const BACKGROUND_COMMAND_TOOL = "background_command";
export const READ_ONLY_TOOLS = [
	"read",
	"grep",
	"find",
	"ls",
	"spec_search",
	"spec_grep",
	"spec_get",
	"spec_graph",
	"spec_validate",
	"web_search",
	"fetch_content",
	"get_search_content",
	"source_check",
] as const;
export const PLAN_TOOL = "write_plan";
export const CLONE_TOOL = "clone_repo";
const LISTED_ONLY_TOOLS = [PLAN_TOOL, CLONE_TOOL];
const EDIT_TOOLS = ["read", "edit", "write", "bash"];
const MUTATING_TOOLS = ["edit", "write", "bash", "powershell"];
const MUTATING_DEFAULTS = ["edit", "write", "bash"];

/** Whether an access level changes files: `edit` in the shared workspace, `isolated` in its own one. */
export function writes(access: Access): boolean {
	return access === "edit" || access === "isolated";
}

function rank<T>(levels: readonly T[], value: T): number {
	return levels.indexOf(value);
}

function lower<T>(levels: readonly T[], a: T, b: T): T {
	return rank(levels, a) <= rank(levels, b) ? a : b;
}

function minBudget(a: number | undefined, b: number | undefined): number | undefined {
	if (a === undefined) return b;
	if (b === undefined) return a;
	return Math.min(a, b);
}

function intersectNames(a: AgentNames, b: AgentNames): AgentNames {
	if (a === "all") return b;
	if (b === "all") return a;
	return a.filter((name) => b.includes(name));
}

function deepFreeze(profile: CapabilityProfile): CapabilityProfile {
	const agents = profile.spawn.agents;
	return Object.freeze({
		...profile,
		spawn: Object.freeze({
			depth: profile.spawn.depth,
			agents: agents === "all" ? agents : Object.freeze([...agents]),
		}),
		budget: Object.freeze({ ...profile.budget }),
	});
}

interface SelectionChanges {
	added: string[];
	removed: string[];
}

function selectionChanges(tools: readonly string[]): SelectionChanges | undefined {
	if (tools.length === 0 || !tools.every((entry) => /^[+-]./.test(entry))) return undefined;
	const signs = new Map(tools.map((entry) => [entry.slice(1), entry[0]]));
	const named = (sign: string) =>
		[...signs].flatMap(([name, entrySign]) => (entrySign === sign ? [name] : []));
	return { added: named("+"), removed: named("-") };
}

export function inferAccess(tools: readonly string[] | undefined): Access {
	if (tools === undefined) return "edit";
	const { added, removed } = selectionChanges(tools) ?? { added: tools, removed: MUTATING_TOOLS };
	const mutates = MUTATING_DEFAULTS.some((tool) => !removed.includes(tool));
	return mutates || added.some((tool) => MUTATING_TOOLS.includes(tool)) ? "edit" : "read-only";
}

export type Thoroughness = "quick" | "medium" | "very thorough";
export const THOROUGHNESS_LEVELS: readonly Thoroughness[] = ["quick", "medium", "very thorough"];
const THOROUGHNESS_FACTOR: Record<Thoroughness, number> = {
	quick: 0.5,
	medium: 1,
	"very thorough": 2,
};

export function scaleBudget(
	preset: CapabilityProfile,
	thoroughness: Thoroughness | undefined,
): CapabilityProfile {
	const factor = thoroughness === undefined ? 1 : THOROUGHNESS_FACTOR[thoroughness];
	if (factor === 1) return preset;
	const { turns, minutes } = preset.budget;
	return deepFreeze({
		...preset,
		budget: {
			...(turns !== undefined ? { turns: Math.max(1, Math.round(turns * factor)) } : {}),
			...(minutes !== undefined ? { minutes: Math.max(1, Math.round(minutes * factor)) } : {}),
		},
	});
}

function presetRelation(definition: AgentDefinition, spawnerDepth: number): Relation {
	const setting = definition.relation ?? "worker";
	const relation = setting === "auto" ? (spawnerDepth === 0 ? "fork" : "worker") : setting;
	const allowed = definition.relations;
	return allowed === undefined || allowed.includes(relation) ? relation : (allowed[0] ?? "worker");
}

export function definitionProfile(
	definition: AgentDefinition,
	spawnerDepth = 0,
): CapabilityProfile {
	const access = definition.access ?? inferAccess(definition.tools);
	return deepFreeze({
		relation: presetRelation(definition, spawnerDepth),
		access,
		ask: definition.ask ?? "none",
		spawn: { depth: definition.spawnDepth ?? 0, agents: definition.spawnAgents ?? "all" },
		backgroundCommands: definition.backgroundCommands === true && writes(access),
		budget: {
			...(definition.maxTurns !== undefined ? { turns: definition.maxTurns } : {}),
			...(definition.maxMinutes !== undefined ? { minutes: definition.maxMinutes } : {}),
		},
	});
}

function ceilingProfile(ceiling: Ceiling): CapabilityProfile {
	return {
		relation: "worker",
		access: ceiling.access,
		ask: ceiling.ask ?? "user",
		spawn: { depth: ceiling.depth, agents: "all" },
		backgroundCommands: ceiling.backgroundCommands,
		budget: {
			...(ceiling.turns !== undefined ? { turns: ceiling.turns } : {}),
			...(ceiling.minutes !== undefined ? { minutes: ceiling.minutes } : {}),
		},
	};
}

function allowanceFor(spawner: CapabilityProfile, ceiling: Ceiling, depth: number): Allowance {
	const cap = ceilingProfile(ceiling);
	const by = (parentIsLower: boolean): AllowanceSource => (parentIsLower ? "parent" : "settings");
	const ownDepth = spawner.spawn.depth - 1;
	const capDepth = ceiling.depth - (depth + 1);
	const ownTurns = spawner.budget.turns;
	const ownMinutes = spawner.budget.minutes;
	const turns = minBudget(ownTurns, cap.budget.turns);
	const minutes = minBudget(ownMinutes, cap.budget.minutes);
	const tighter = (own: number | undefined, limit: number | undefined) =>
		own !== undefined && (limit === undefined || own < limit);
	return Object.freeze({
		relations: RELATIONS,
		access: lower(ACCESS_LEVELS, spawner.access, cap.access),
		ask: lower(ASK_LEVELS, spawner.ask, cap.ask),
		spawnDepth: Math.max(0, Math.min(ownDepth, capDepth)),
		agents: spawner.spawn.agents,
		backgroundCommands: spawner.backgroundCommands && cap.backgroundCommands,
		...(turns !== undefined ? { turns } : {}),
		...(minutes !== undefined ? { minutes } : {}),
		setBy: Object.freeze({
			relation: "settings",
			access: by(rank(ACCESS_LEVELS, spawner.access) < rank(ACCESS_LEVELS, cap.access)),
			ask: by(rank(ASK_LEVELS, spawner.ask) < rank(ASK_LEVELS, cap.ask)),
			spawn_depth: by(ownDepth < capDepth),
			spawn_agents: by(spawner.spawn.agents !== "all"),
			background_commands: by(!spawner.backgroundCommands && cap.backgroundCommands),
			max_turns: by(tighter(ownTurns, cap.budget.turns)),
			max_minutes: by(tighter(ownMinutes, cap.budget.minutes)),
		}),
	});
}

export function rootAllowance(ceiling: Ceiling): Allowance {
	return allowanceFor(ceilingProfile(ceiling), ceiling, 0);
}

export function childAllowance(
	profile: CapabilityProfile,
	ceiling: Ceiling,
	depth: number,
): Allowance {
	return allowanceFor(profile, ceiling, depth);
}

export function clampToAllowance(
	preset: CapabilityProfile,
	allowance: Allowance,
): CapabilityProfile {
	const turns = minBudget(preset.budget.turns, allowance.turns);
	const minutes = minBudget(preset.budget.minutes, allowance.minutes);
	const access = lower(ACCESS_LEVELS, preset.access, allowance.access);
	return deepFreeze({
		relation: allowance.relations.includes(preset.relation) ? preset.relation : "worker",
		access,
		ask: lower(ASK_LEVELS, preset.ask, allowance.ask),
		spawn: {
			depth: Math.min(preset.spawn.depth, allowance.spawnDepth),
			agents: intersectNames(preset.spawn.agents, allowance.agents),
		},
		backgroundCommands: preset.backgroundCommands && allowance.backgroundCommands && writes(access),
		budget: {
			...(turns !== undefined ? { turns } : {}),
			...(minutes !== undefined ? { minutes } : {}),
		},
	});
}

function quoted(names: readonly string[]): string {
	return names.map((name) => `"${name}"`).join(", ");
}

function refusal(
	field: AllowanceField,
	requested: string,
	allowed: string,
	allowance: Allowance,
): string {
	const setBy = allowance.setBy[field] === "parent" ? "your parent" : "the user's settings";
	return `Refused: ${field} ${requested} exceeds this agent's allowance (${allowed}, set by ${setBy}). Do not retry with a higher value; use ${allowed} or do the step yourself.`;
}

function unavailable(field: AllowanceField, value: string, use: string): string {
	return `Refused: ${field} "${value}" is not available in this version. Do not retry with it; use ${use}.`;
}

function budgetText(value: number | undefined): string {
	return value === undefined ? "no limit" : String(value);
}

export function describeAgents(agents: AgentNames): string {
	if (agents === "all") return "any";
	return agents.length === 0 ? "none" : agents.join(", ");
}

function relationRefusal(value: string, name: string, allowed: readonly Relation[]): string {
	const clean =
		allowed.length === 1 && allowed[0] === "worker" ? "; a worker starts with a clean context" : "";
	return `Refused: relation "${value}" is not available for "${name}" (it allows only ${quoted(allowed)}${clean}). Do not retry with relation "${value}"; leave relation out or use ${allowed.map((r) => `"${r}"`).join(" or ")}.`;
}

function accessChoices(allowance: Allowance): string {
	const levels = ACCESS_LEVELS.slice(0, rank(ACCESS_LEVELS, allowance.access) + 1)
		.filter((level) => level !== "isolated")
		.map((level) => `"${level}"`);
	return levels.length === 1
		? (levels[0] ?? "")
		: `${levels.slice(0, -1).join(", ")} or ${levels.at(-1)}`;
}

/** The refusal for an `isolated` profile in a host that offers no isolation provider. */
export function isolationUnavailable(allowance: Allowance): string {
	return `Refused: access "isolated" is not available in this host. Do not retry with it; use ${accessChoices(allowance)}.`;
}

export interface DefinitionLimits {
	name: string;
	relations?: readonly Relation[];
}

export function resolveProfile(
	preset: CapabilityProfile,
	request: ProfileRequest,
	allowance: Allowance,
	limits?: DefinitionLimits,
): { effective: CapabilityProfile } | { refusal: string } {
	const base = clampToAllowance(preset, allowance);
	let relation = base.relation;
	if (request.relation !== undefined) {
		const allowed = allowance.relations.join(" or ");
		if (RESERVED_RELATIONS.includes(request.relation))
			return { refusal: unavailable("relation", request.relation, allowed) };
		const own = limits?.relations;
		if (limits && own && !own.some((candidate) => candidate === request.relation))
			return { refusal: relationRefusal(request.relation, limits.name, own) };
		const match = allowance.relations.find((candidate) => candidate === request.relation);
		if (!match)
			return { refusal: refusal("relation", `"${request.relation}"`, allowed, allowance) };
		relation = match;
	}
	let access = base.access;
	if (request.access !== undefined) {
		const match = ACCESS_LEVELS.find((candidate) => candidate === request.access);
		if (!match || rank(ACCESS_LEVELS, match) > rank(ACCESS_LEVELS, allowance.access))
			return { refusal: refusal("access", `"${request.access}"`, allowance.access, allowance) };
		access = match;
	}
	let depth = base.spawn.depth;
	if (request.spawnDepth !== undefined) {
		if (request.spawnDepth > allowance.spawnDepth)
			return {
				refusal: refusal(
					"spawn_depth",
					String(request.spawnDepth),
					String(allowance.spawnDepth),
					allowance,
				),
			};
		depth = request.spawnDepth;
	}
	let agents = base.spawn.agents;
	if (request.spawnAgents !== undefined) {
		const allowedAgents = allowance.agents;
		const outside =
			allowedAgents === "all"
				? []
				: request.spawnAgents.filter((name) => !allowedAgents.includes(name));
		if (outside.length > 0)
			return {
				refusal: refusal("spawn_agents", quoted(outside), describeAgents(allowedAgents), allowance),
			};
		agents = [...request.spawnAgents];
	}
	let backgroundCommands = base.backgroundCommands;
	if (request.backgroundCommands !== undefined) {
		if (request.backgroundCommands && !allowance.backgroundCommands)
			return { refusal: refusal("background_commands", "true", "false", allowance) };
		if (request.backgroundCommands && !writes(access))
			return {
				refusal:
					'Refused: background_commands true needs access "edit" or "isolated"; a read-only subagent cannot run background commands. Do not retry with both; drop background_commands or use access "edit".',
			};
		backgroundCommands = request.backgroundCommands;
	}
	let turns = base.budget.turns;
	if (request.maxTurns !== undefined) {
		if (allowance.turns !== undefined && request.maxTurns > allowance.turns)
			return {
				refusal: refusal(
					"max_turns",
					String(request.maxTurns),
					budgetText(allowance.turns),
					allowance,
				),
			};
		turns = request.maxTurns;
	}
	let minutes = base.budget.minutes;
	if (request.maxMinutes !== undefined) {
		if (allowance.minutes !== undefined && request.maxMinutes > allowance.minutes)
			return {
				refusal: refusal(
					"max_minutes",
					String(request.maxMinutes),
					budgetText(allowance.minutes),
					allowance,
				),
			};
		minutes = request.maxMinutes;
	}
	return {
		effective: deepFreeze({
			relation,
			access,
			ask: base.ask,
			spawn: { depth, agents },
			backgroundCommands: backgroundCommands && writes(access),
			budget: {
				...(turns !== undefined ? { turns } : {}),
				...(minutes !== undefined ? { minutes } : {}),
			},
		}),
	};
}

function describeTree(tree: TreeBudget | undefined): string {
	const turns =
		tree?.turns === undefined
			? "no turn limit"
			: `${tree.turns} turns${tree.turnsMax !== undefined && tree.turnsMax > tree.turns ? ` (tree_budget_turns up to ${tree.turnsMax})` : ""}`;
	const cost = tree?.costUsd === undefined ? "" : `, $${tree.costUsd} cost cap`;
	return `subagent budget per request ${turns}${cost}`;
}

export function describeAllowance(allowance: Allowance, tree?: TreeBudget | false): string {
	return [
		`access up to ${allowance.access}`,
		`relation ${allowance.relations.join(" or ")}`,
		`spawn_depth up to ${allowance.spawnDepth}`,
		`spawn_agents ${describeAgents(allowance.agents)}`,
		`background_commands ${allowance.backgroundCommands ? "allowed" : "off"}`,
		`max_turns ${allowance.turns === undefined ? "no limit" : `up to ${allowance.turns}`}`,
		`max_minutes ${allowance.minutes === undefined ? "no limit" : `up to ${allowance.minutes}`}`,
		...(tree === false ? [] : [describeTree(tree)]),
	].join("; ");
}

/** Why a child started under an earlier allowance may not run again under the current one. */
export function resumeRefusal(
	profile: CapabilityProfile,
	allowance: Allowance,
): string | undefined {
	const above = (field: AllowanceField, value: string, allowed: string) => {
		const setBy = allowance.setBy[field] === "parent" ? "your parent" : "the user's settings";
		return `Refused: this subagent was started with ${field} ${value}, above this agent's allowance now (${allowed}, set by ${setBy}). Do not retry the resume; start a new subagent within the allowance or do the step yourself.`;
	};
	if (rank(ACCESS_LEVELS, profile.access) > rank(ACCESS_LEVELS, allowance.access))
		return above("access", `"${profile.access}"`, allowance.access);
	if (profile.spawn.depth > allowance.spawnDepth)
		return above("spawn_depth", String(profile.spawn.depth), String(allowance.spawnDepth));
	const agents = profile.spawn.agents;
	const allowedAgents = allowance.agents;
	if (
		profile.spawn.depth > 0 &&
		allowedAgents !== "all" &&
		(agents === "all" || agents.some((name) => !allowedAgents.includes(name)))
	)
		return above("spawn_agents", describeAgents(agents), describeAgents(allowedAgents));
	if (profile.backgroundCommands && !allowance.backgroundCommands)
		return above("background_commands", "true", "false");
	return undefined;
}

export interface DeriveToolsOptions {
	keepBase?: boolean;
	readOnlyTools?: readonly string[];
	guardedBash?: boolean;
}

export interface DerivedTools {
	tools?: string[];
	excludeTools: string[];
}

export function deriveTools(
	profile: CapabilityProfile,
	base: readonly string[] | undefined,
	options: DeriveToolsOptions = {},
): DerivedTools {
	const granted: string[] = [
		...(profile.spawn.depth > 0 ? [...SUBAGENT_TOOLS, ANSWER_SUBAGENT_TOOL] : []),
		...(profile.backgroundCommands && writes(profile.access) ? [BACKGROUND_COMMAND_TOOL] : []),
		...(profile.ask === "none" ? [] : [ASK_TOOLS[profile.ask]]),
		...LISTED_ONLY_TOOLS.filter((name) => base?.includes(name)),
	];
	const withheld = [
		...SUBAGENT_TOOLS,
		ANSWER_SUBAGENT_TOOL,
		BACKGROUND_COMMAND_TOOL,
		...Object.values(ASK_TOOLS),
		...LISTED_ONLY_TOOLS,
	].filter((name) => !granted.includes(name));
	const changes = base && selectionChanges(base);
	if (base && changes && (options.keepBase || writes(profile.access)))
		return { tools: [...base], excludeTools: withheld };
	let tools: string[] | undefined;
	if (options.keepBase) tools = base === undefined ? undefined : [...base];
	else if (!writes(profile.access)) {
		const allowed = [
			...READ_ONLY_TOOLS,
			...(options.readOnlyTools ?? []),
			...(options.guardedBash ? ["bash"] : []),
		];
		const listed = changes ? allowed.filter((name) => !changes.removed.includes(name)) : base;
		tools = (listed ?? allowed).filter((name) => allowed.includes(name));
	} else tools = base === undefined ? undefined : [...base, ...EDIT_TOOLS];
	if (tools !== undefined)
		tools = [...new Set([...tools.filter((name) => !withheld.includes(name)), ...granted])];
	return { ...(tools !== undefined ? { tools } : {}), excludeTools: withheld };
}

export function isNodeProfile(value: unknown): value is NodeProfile {
	if (!isCapabilityProfile(value)) return false;
	const depth: unknown = Reflect.get(value, "depth");
	const ledgerId: unknown = Reflect.get(value, "ledgerId");
	const checks: unknown = Reflect.get(value, "checks");
	const owns: unknown = Reflect.get(value, "owns");
	const strings = (list: unknown) =>
		list === undefined || (Array.isArray(list) && list.every((item) => typeof item === "string"));
	return (
		typeof depth === "number" &&
		(ledgerId === undefined || typeof ledgerId === "string") &&
		strings(checks) &&
		strings(owns)
	);
}

export function isCapabilityProfile(value: unknown): value is CapabilityProfile {
	if (typeof value !== "object" || value === null) return false;
	const { relation, access, ask, spawn, backgroundCommands, budget } = value as Record<
		string,
		unknown
	>;
	if (typeof spawn !== "object" || spawn === null) return false;
	const { depth, agents } = spawn as Record<string, unknown>;
	return (
		RELATIONS.some((candidate) => candidate === relation) &&
		ACCESS_LEVELS.some((candidate) => candidate === access) &&
		ASK_LEVELS.some((candidate) => candidate === ask) &&
		typeof depth === "number" &&
		(agents === "all" ||
			(Array.isArray(agents) && agents.every((name) => typeof name === "string"))) &&
		typeof backgroundCommands === "boolean" &&
		typeof budget === "object" &&
		budget !== null
	);
}
