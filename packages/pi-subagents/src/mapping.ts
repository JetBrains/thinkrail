import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import type { SessionOptions } from "pi-delegation";
import type { AgentDefinition } from "./definitions";
import { isThinkingLevel, THINKING_LEVELS } from "./thinking";

export const RECURSION_GUARD_TOOLS = ["Agent", "get_subagent_result"] as const;

const LISTED_MODELS_LIMIT = 20;

type ModelRef = Pick<Model<string>, "provider" | "id">;
type ModelMatch =
	| { model: ModelRef }
	| { reason: "missing" }
	| { reason: "ambiguous"; candidates: ModelRef[] };

const NUMBER_TOKEN = /^\d+$/;
const MONTH = "(?:0[1-9]|1[0-2])";
const SNAPSHOT_DATE = new RegExp(
	`(?<![0-9])(?:\\d{4}-\\d{2}-\\d{2}|${MONTH}-20\\d{2}|${MONTH}-(?:0[1-9]|[12]\\d|3[01])(?=$|:)|\\d{4,8})(?![0-9])`,
	"g",
);

function normalizeDate(raw: string): string {
	const [first = "", second] = raw.split("-", 3);
	return second?.length === 4 ? `${second}${first}` : raw.replaceAll("-", "");
}

function tokens(text: string): string[] {
	return text.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? [];
}

function wordMatch(refTokens: readonly string[], id: string): boolean {
	const idTokens = tokens(id);
	const last = refTokens.length - 1;
	for (let start = 0; start + last < idTokens.length; start++) {
		if (
			refTokens.every((token, i) =>
				i === last ? idTokens[start + i]?.startsWith(token) : idTokens[start + i] === token,
			)
		)
			return true;
	}
	return false;
}

function idParts(id: string): string[] {
	return id.toLowerCase().match(/\d+(?:\.\d+)?[bmkt](?![a-z])|[a-z]+|[0-9]+/g) ?? [];
}

function family(id: string): string {
	return idParts(id)
		.filter((part) => !NUMBER_TOKEN.test(part))
		.join("-");
}

function snapshot(id: string): { version: number[]; date: string } {
	return {
		version: idParts(id.replace(SNAPSHOT_DATE, "-"))
			.filter((part) => NUMBER_TOKEN.test(part))
			.map(Number),
		date: (id.match(SNAPSHOT_DATE) ?? []).map(normalizeDate).join(""),
	};
}

function compareNewest(a: string, b: string): number {
	const [sa, sb] = [snapshot(a), snapshot(b)];
	for (let i = 0; i < Math.max(sa.version.length, sb.version.length); i++) {
		const diff = (sb.version[i] ?? 0) - (sa.version[i] ?? 0);
		if (diff !== 0) return diff;
	}
	if ((sa.date === "") !== (sb.date === "")) return sa.date === "" ? -1 : 1;
	return sa.date.length === sb.date.length ? Number(sb.date) - Number(sa.date) : 0;
}

function pickCandidate(candidates: readonly ModelRef[]): ModelMatch {
	const groups = new Map<string, ModelRef[]>();
	for (const { provider, id } of candidates) {
		const key = `${provider}\u0000${family(id)}`;
		const group = groups.get(key) ?? [];
		if (!group.some((model) => model.id === id)) group.push({ provider, id });
		groups.set(key, group);
	}
	const survivors = [...groups.values()].flatMap((group) => {
		const newest = group.reduce((best, model) =>
			compareNewest(model.id, best.id) < 0 ? model : best,
		);
		return group.filter((model) => compareNewest(model.id, newest.id) === 0);
	});
	const [only] = survivors;
	return survivors.length === 1 && only
		? { model: only }
		: { reason: "ambiguous", candidates: survivors };
}

function matchModelRef(ref: string, available: readonly ModelRef[]): ModelMatch {
	let pool = available;
	let text = ref;
	const slash = ref.indexOf("/");
	if (slash > 0) {
		const qualifier = ref.slice(0, slash).toLowerCase();
		const scoped = available.filter((model) => model.provider.toLowerCase() === qualifier);
		if (scoped.length > 0) {
			pool = scoped;
			text = ref.slice(slash + 1);
		}
	}
	if (text === "") return { reason: "missing" };
	const refTokens = text.includes(":") ? [] : tokens(text);
	const tiers: (() => ModelRef[])[] = [
		() => pool.filter((model) => model.id === text),
		() => (pool === available ? [] : available.filter((model) => model.id === ref)),
		() => pool.filter((model) => model.id.startsWith(text)),
		() => (refTokens.length > 0 ? pool.filter((model) => wordMatch(refTokens, model.id)) : []),
	];
	for (const tier of tiers) {
		const candidates = tier();
		if (candidates.length > 0) return pickCandidate(candidates);
	}
	return { reason: "missing" };
}

export function resolveModelRef(ref: string, available: readonly ModelRef[]): ModelRef | undefined {
	const match = matchModelRef(ref, available);
	return "model" in match ? match.model : undefined;
}

function matchWithThinking(ref: string, available: readonly ModelRef[]) {
	const match = matchModelRef(ref, available);
	const colon = ref.lastIndexOf(":");
	const suffix = ref.slice(colon + 1);
	if ("reason" in match && match.reason === "missing" && colon > 0 && isThinkingLevel(suffix)) {
		const lookupRef = ref.slice(0, colon);
		return {
			lookupRef,
			match: matchModelRef(lookupRef, available),
			thinking: suffix,
			invalidSuffix: false,
		};
	}
	return {
		lookupRef: ref,
		match,
		thinking: undefined,
		invalidSuffix: colon >= 0 && !isThinkingLevel(suffix),
	};
}

export function resolveDefinitionThinking(
	definition: Pick<AgentDefinition, "model" | "thinking">,
	available: readonly ModelRef[],
): ThinkingLevel | undefined {
	if (definition.thinking !== undefined || !definition.model?.includes(":"))
		return definition.thinking;
	const { match, thinking } = matchWithThinking(definition.model, available);
	return "model" in match ? thinking : undefined;
}

const BRIDGE = `## Subagent protocol

You are a subagent: you run non-interactively on one delegated task. Nobody answers questions —
never ask; decide and note assumptions instead. Your final message is your entire report to the
delegating agent: make it self-contained, concrete, and free of filler.`;

function gitBranch(cwd: string): string | undefined {
	try {
		for (let dir = resolve(cwd); ; dir = dirname(dir)) {
			const dotGit = join(dir, ".git");
			const stat = statSync(dotGit, { throwIfNoEntry: false });
			if (stat) {
				const gitDir = stat.isDirectory()
					? dotGit
					: readFileSync(dotGit, "utf8")
							.match(/^gitdir: *(.+)$/m)?.[1]
							?.trim();
				if (!gitDir) return undefined;
				const head = readFileSync(
					join(isAbsolute(gitDir) ? gitDir : join(dir, gitDir), "HEAD"),
					"utf8",
				);
				return head.match(/^ref: refs\/heads\/(.+)$/m)?.[1]?.trim();
			}
			if (dirname(dir) === dir) return undefined;
		}
	} catch {
		return undefined;
	}
}

export function buildChildSystemPrompt(definition: AgentDefinition, cwd: string): string {
	const branch = gitBranch(cwd);
	const env = [
		"## Environment",
		`- Working directory: ${cwd}`,
		...(branch !== undefined ? [`- Git branch: ${branch}`] : []),
		`- Platform: ${process.platform}`,
	].join("\n");
	return `${definition.systemPrompt.trim()}\n\n${BRIDGE}\n\n${env}`;
}

function listRefs(models: readonly ModelRef[]): string {
	const listed = models
		.slice(0, LISTED_MODELS_LIMIT)
		.map((model) => `${model.provider}/${model.id}`)
		.join(", ");
	const more =
		models.length > LISTED_MODELS_LIMIT ? ` (+${models.length - LISTED_MODELS_LIMIT} more)` : "";
	return `${listed}${more}`;
}

function availableModelsHint(available: readonly ModelRef[]): string {
	if (available.length === 0) return " No models are available in this session.";
	return ` Available models: ${listRefs(available)}.`;
}

export interface AgentDefaults {
	role: { model: ModelRef | "parent" | "global"; effort: ThinkingLevel | "parent" | "global" };
	global: { model: ModelRef | "parent"; effort: ThinkingLevel | "parent" };
	unavailable: "fallback" | "stop";
}

function resolveDefaults(
	name: string,
	defaults: AgentDefaults,
	available: readonly ModelRef[],
	needModel: boolean,
) {
	const { role, global } = defaults;
	let model = role.model === "global" ? global.model : role.model;
	let effort = role.effort === "global" ? global.effort : role.effort;
	const warnings: string[] = [];
	let layer = role.model === "global" ? "global" : "role";
	while (needModel && model !== "parent") {
		const { provider, id } = model;
		if (available.some((m) => m.provider === provider && m.id === id)) break;
		const reason = `Agent "${name}" ${layer} default model "${provider}/${id}" is unavailable.`;
		if (defaults.unavailable === "stop") throw new Error(`${reason} Delegation stopped.`);
		const useGlobal = layer === "role";
		warnings.push(
			`${reason} Falling back to ${useGlobal ? "global defaults" : "the parent session"}.`,
		);
		model = useGlobal ? global.model : "parent";
		effort = useGlobal ? global.effort : "parent";
		layer = "global";
	}
	return {
		model: model === "parent" ? undefined : model,
		thinkingLevel: effort === "parent" ? undefined : effort,
		warning: warnings.join(" "),
	};
}

export interface SpawnMapping {
	modelWarning?: string;
	session: SessionOptions;
	maxTurns?: number;
}

export function toSpawnMapping(
	definition: AgentDefinition,
	options: {
		cwd: string;
		availableModels: readonly ModelRef[];
		defaults?: AgentDefaults;
		model?: string;
	},
): SpawnMapping {
	let model: { provider: string; id: string } | undefined;
	let thinkingLevel = definition.thinking;
	const invocation = options.model;
	const alias = invocation?.toLowerCase();
	const inherit = alias === "inherit" || alias === "parent";
	const modelRef =
		definition.model ??
		(inherit || alias === "default" || !invocation?.trim() ? undefined : invocation);
	if (modelRef !== undefined) {
		const { lookupRef, match, thinking, invalidSuffix } = matchWithThinking(
			modelRef,
			options.availableModels,
		);
		thinkingLevel ??= thinking;
		if ("reason" in match) {
			const selection = definition.model !== undefined ? "pins" : "requests";
			const reason =
				match.reason === "ambiguous"
					? `is ambiguous — it matches ${listRefs(match.candidates)}. Retry with one of them as "provider/id"`
					: "is not available in this session";
			const base = lookupRef === modelRef ? "" : ` (base "${lookupRef}")`;
			const hint =
				match.reason === "missing" && invalidSuffix
					? `; supported thinking suffixes: ${THINKING_LEVELS.join(", ")}`
					: "";
			const omit =
				selection !== "requests"
					? ""
					: options.defaults
						? ' Use model "parent" to inherit the parent model and thinking.'
						: " Leave model out to use the parent's model.";
			const guidance =
				match.reason === "missing"
					? `.${availableModelsHint(options.availableModels)}${omit}`
					: ".";
			throw new Error(
				`Agent "${definition.name}" ${selection} model "${modelRef}"${base}, which ${reason}${hint}${guidance}`,
			);
		}
		model = match.model;
	}
	let modelWarning: string | undefined;
	if (!inherit && options.defaults && (!model || thinkingLevel === undefined)) {
		const defaults = resolveDefaults(
			definition.name,
			options.defaults,
			options.availableModels,
			!model,
		);
		model ??= defaults.model;
		thinkingLevel ??= defaults.thinkingLevel;
		modelWarning = defaults.warning;
	}
	return {
		...(modelWarning ? { modelWarning } : {}),
		session: {
			systemPrompt: buildChildSystemPrompt(definition, options.cwd),
			...(model !== undefined ? { model } : {}),
			...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
			...(definition.tools !== undefined ? { tools: definition.tools } : {}),
			excludeTools: [...RECURSION_GUARD_TOOLS],
			...(definition.inheritProjectContext === true ? { contextFiles: true } : {}),
			...(definition.skills !== undefined ? { skills: definition.skills } : {}),
			...(definition.extensions === true ? { extensions: true } : {}),
		},
		...(definition.maxTurns !== undefined ? { maxTurns: definition.maxTurns } : {}),
	};
}
