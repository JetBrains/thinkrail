import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import type { SessionOptions } from "pi-delegation";
import type { AgentDefinition } from "./definitions";
import {
	ASK_TOOLS,
	type Ask,
	type CapabilityProfile,
	clampToAllowance,
	type DerivedTools,
	definitionProfile,
	deriveTools,
	inferAccess,
	PURE_PI_CEILING,
	rootAllowance,
	SUBAGENT_TOOLS,
} from "./profile";
import { isThinkingLevel, THINKING_LEVELS } from "./thinking";

export const RECURSION_GUARD_TOOLS = SUBAGENT_TOOLS;

const PARENT_MODEL_ALIASES = new Set(["inherit", "parent", "default"]);
const LISTED_MODELS_LIMIT = 20;

type ModelRef = Pick<Model<string>, "provider" | "id">;
export type ModelMatch =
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

export function matchReference(
	modelRef: string,
	available: readonly ModelRef[],
): { match: ModelMatch; lookupRef: string; suffixThinking?: ThinkingLevel } {
	const match = matchModelRef(modelRef, available);
	const colon = modelRef.lastIndexOf(":");
	const suffix = modelRef.slice(colon + 1);
	if ("reason" in match && match.reason === "missing" && colon > 0 && isThinkingLevel(suffix)) {
		const lookupRef = modelRef.slice(0, colon);
		return { match: matchModelRef(lookupRef, available), lookupRef, suffixThinking: suffix };
	}
	return { match, lookupRef: modelRef };
}

export function definitionTools(
	definition: AgentDefinition,
	profile: CapabilityProfile,
	options: { readOnlyTools?: readonly string[]; guardedBash?: boolean } = {},
): DerivedTools {
	return deriveTools(profile, definition.tools, {
		keepBase: definition.access === undefined && profile.access === inferAccess(definition.tools),
		...(options.readOnlyTools !== undefined ? { readOnlyTools: options.readOnlyTools } : {}),
		...(options.guardedBash !== undefined ? { guardedBash: options.guardedBash } : {}),
	});
}

export function resolveModelRef(ref: string, available: readonly ModelRef[]): ModelRef | undefined {
	const match = matchModelRef(ref, available);
	return "model" in match ? match.model : undefined;
}

const BRIDGE = `## Subagent protocol

You are a subagent: you run non-interactively on one delegated task. Nobody answers questions —
never ask; decide and note assumptions instead. Your final message is your entire report to the
delegating agent: make it self-contained, concrete, and free of filler.`;

function askingBridge(tool: string, whom: string): string {
	return `## Subagent protocol

You are a subagent working on one delegated task. When you cannot proceed responsibly without a
decision only ${whom} can make (a real ambiguity, a choice with trade-offs, missing information, or an
action that needs the user's approval), ask with ${tool} and wait for the answer; keep questions rare,
specific and self-contained. Otherwise decide and note assumptions. Your final message is your entire
report to the delegating agent: make it self-contained, concrete, and free of filler.`;
}

const BRIDGES: Readonly<Record<Ask, string>> = {
	none: BRIDGE,
	parent: askingBridge(ASK_TOOLS.parent, "your parent (the agent that delegated to you)"),
	user: askingBridge(ASK_TOOLS.user, "the user"),
};

const ISOLATED_SECTION = `## Your worktree

You work in your own git worktree (the working directory below), a copy of your parent's workspace.
Change files only there, and leave your changes uncommitted: they reach your parent's workspace only
when they are applied after your run, and your report says what you changed.`;

const FORK_BRIDGE = `The conversation before your task is your parent's, copied up to the moment it delegated to
you. Use it as context only: act on the delegated task, not on earlier requests.`;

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

function checksSection(checks: readonly string[]): string {
	return [
		"## Checks you may run",
		"",
		"Your bash runs read-only commands and these project checks, with extra arguments that do not start with `-`:",
		...checks.map((check) => `- \`${check}\``),
	].join("\n");
}

export function buildChildSystemPrompt(
	definition: AgentDefinition,
	cwd: string,
	forked = false,
	checks: readonly string[] = [],
	findings?: string,
	ask: Ask = "none",
	isolated = false,
): string {
	const branch = gitBranch(cwd);
	const env = [
		"## Environment",
		`- Working directory: ${cwd}`,
		...(branch !== undefined ? [`- Git branch: ${branch}`] : []),
		`- Platform: ${process.platform}`,
	].join("\n");
	const bridge = forked ? `${BRIDGES[ask]}\n\n${FORK_BRIDGE}` : BRIDGES[ask];
	const checkText = `${isolated ? `${ISOLATED_SECTION}\n\n` : ""}${checks.length > 0 ? `${checksSection(checks)}\n\n` : ""}`;
	const report = definition.report === "findings" && findings ? `\n\n${findings.trim()}` : "";
	return `${definition.systemPrompt.trim()}${report}\n\n${bridge}\n\n${checkText}${env}`;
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

export interface SpawnMapping {
	session: SessionOptions;
	maxTurns?: number;
}

export function toSpawnMapping(
	definition: AgentDefinition,
	options: {
		cwd: string;
		availableModels: readonly Pick<Model<string>, "provider" | "id">[];
		model?: string;
		profile?: CapabilityProfile;
		readOnlyTools?: readonly string[];
		guardedBash?: boolean;
		tierModel?: () => Pick<Model<string>, "provider" | "id"> | undefined;
		checks?: readonly string[];
		findings?: string;
	},
): SpawnMapping {
	const profile =
		options.profile ??
		clampToAllowance(definitionProfile(definition), rootAllowance(PURE_PI_CEILING));
	let model: { provider: string; id: string } | undefined;
	let thinkingLevel = definition.thinking;
	const invocationRef =
		options.model === undefined ||
		options.model.trim() === "" ||
		PARENT_MODEL_ALIASES.has(options.model.toLowerCase())
			? undefined
			: options.model;
	const modelRef = definition.model ?? invocationRef;
	if (modelRef !== undefined) {
		const { match, lookupRef, suffixThinking } = matchReference(modelRef, options.availableModels);
		thinkingLevel ??= suffixThinking;
		const colon = modelRef.lastIndexOf(":");
		const suffix = modelRef.slice(colon + 1);
		if ("reason" in match) {
			const selection = definition.model !== undefined ? "pins" : "requests";
			const reason =
				match.reason === "ambiguous"
					? `is ambiguous — it matches ${listRefs(match.candidates)}. Retry with one of them as "provider/id"`
					: "is not available in this session";
			const base = lookupRef === modelRef ? "" : ` (base "${lookupRef}")`;
			const hint =
				match.reason === "missing" && colon >= 0 && !isThinkingLevel(suffix)
					? `; supported thinking suffixes: ${THINKING_LEVELS.join(", ")}`
					: "";
			const omit = selection === "requests" ? " Leave model out to use the parent's model." : "";
			const guidance =
				match.reason === "missing"
					? `.${availableModelsHint(options.availableModels)}${omit}`
					: ".";
			throw new Error(
				`Agent "${definition.name}" ${selection} model "${modelRef}"${base}, which ${reason}${hint}${guidance}`,
			);
		}
		model = match.model;
	} else model = options.tierModel?.();
	const { tools, excludeTools } = definitionTools(definition, profile, options);
	return {
		session: {
			systemPrompt: buildChildSystemPrompt(
				definition,
				options.cwd,
				profile.relation === "fork",
				profile.access === "verify" ? (options.checks ?? []) : [],
				options.findings,
				profile.ask,
				profile.access === "isolated",
			),
			...(model !== undefined ? { model } : {}),
			...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
			...(tools !== undefined ? { tools } : {}),
			excludeTools,
			...(definition.inheritProjectContext === true ? { contextFiles: true } : {}),
			...(definition.skills !== undefined ? { skills: definition.skills } : {}),
			...(definition.extensions === true ? { extensions: true } : {}),
		},
		...(profile.budget.turns !== undefined ? { maxTurns: profile.budget.turns } : {}),
	};
}
