import {
	isSubagentName,
	type SubagentCatalogEntry,
	type SubagentCeilingOverride,
	type SubagentDefinitionEntry,
	type SubagentDraft,
	type SubagentLimitField,
	type SubagentProblem,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import type { Translator } from "@thinkrail/locales/react";
import { ACCESS_LABEL } from "./SubagentSettings";
import { SETTING } from "./settingsCatalog";

export const BLANK_DRAFT: SubagentDraft = { name: "", description: "", systemPrompt: "" };

export const KNOWN_TOOLS = [
	"read",
	"grep",
	"find",
	"ls",
	"bash",
	"edit",
	"write",
	"web_search",
	"fetch_content",
	"spec_search",
	"spec_grep",
	"spec_get",
	"spec_graph",
	"write_plan",
	"clone_repo",
] as const;

export type AgentGroup = SubagentDefinitionEntry["source"];
export const AGENT_GROUPS: readonly AgentGroup[] = ["builtin", "personal", "project"];

export function groupAgents(
	entries: readonly SubagentDefinitionEntry[],
): Record<AgentGroup, SubagentDefinitionEntry[]> {
	return {
		builtin: entries.filter((entry) => entry.source === "builtin"),
		personal: entries.filter((entry) => entry.source === "personal"),
		project: entries.filter((entry) => entry.source === "project"),
	};
}

export function agentKey(entry: Pick<SubagentDefinitionEntry, "name" | "path">): string {
	return entry.path ?? `builtin:${entry.name}`;
}

export function uniqueName(base: string, taken: ReadonlySet<string>): string {
	const stem = base.slice(0, 58) || "agent";
	if (!taken.has(`${stem}-copy`)) return `${stem}-copy`;
	for (let index = 2; ; index++)
		if (!taken.has(`${stem}-copy-${index}`)) return `${stem}-copy-${index}`;
}

export type NameIssue = "format" | "builtin" | "taken";

export function nameIssue(
	name: string,
	context: { builtins: ReadonlySet<string>; taken: ReadonlySet<string>; original?: string },
): NameIssue | null {
	const trimmed = name.trim();
	if (context.original !== undefined && trimmed === context.original) return null;
	if (!isSubagentName(trimmed)) return "format";
	if (context.builtins.has(trimmed)) return "builtin";
	return context.taken.has(trimmed) ? "taken" : null;
}

export const NAME_ISSUE_TEXT: Record<NameIssue, MessageKey> = {
	format: "settings.agents.problem.name-format",
	builtin: "settings.agents.nameBuiltin",
	taken: "settings.agents.nameTaken",
};

function canonical(draft: SubagentDraft): string {
	const sorted = Object.keys(draft)
		.sort()
		.flatMap((key) => {
			const value = draft[key as keyof SubagentDraft];
			return value === undefined ? [] : [[key, value]];
		});
	return JSON.stringify(sorted);
}

export function sameDraft(a: SubagentDraft, b: SubagentDraft): boolean {
	return canonical(a) === canonical(b);
}

export function withField<K extends keyof SubagentDraft>(
	draft: SubagentDraft,
	key: K,
	value: SubagentDraft[K] | undefined,
): SubagentDraft {
	const next = { ...draft };
	if (value === undefined) delete next[key];
	else next[key] = value;
	return next;
}

export function wholeNumber(text: string): number | undefined | null {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	return /^\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed)) ? Number(trimmed) : null;
}

export function nameList(text: string): string[] {
	return [
		...new Set(
			text
				.split(",")
				.map((item) => item.trim())
				.filter(Boolean),
		),
	];
}

export type ModelChoice = "inherit" | "fast" | "strongest" | "specific";

export function modelChoice(draft: SubagentDraft): ModelChoice {
	if (draft.model !== undefined) return "specific";
	if (draft.modelTier !== undefined) return draft.modelTier;
	return draft.modelVendor === "other" ? "strongest" : "inherit";
}

export function withModelChoice(draft: SubagentDraft, choice: ModelChoice): SubagentDraft {
	const cleared = withField(withField(draft, "model", undefined), "modelTier", undefined);
	if (choice === "inherit") return withField(cleared, "modelVendor", undefined);
	if (choice === "specific")
		return withField(withField(cleared, "modelVendor", undefined), "model", draft.model ?? "");
	return withField(cleared, "modelTier", choice);
}

export function problemsFor(
	problems: readonly SubagentProblem[],
	keys: readonly string[],
): SubagentProblem[] {
	return problems.filter((problem) => problem.key !== undefined && keys.includes(problem.key));
}

const PROBLEM_TEXT: Record<SubagentProblem["code"], MessageKey> = {
	"no-frontmatter": "settings.agents.problem.no-frontmatter",
	"missing-name": "settings.agents.problem.missing-name",
	"missing-description": "settings.agents.problem.missing-description",
	"missing-prompt": "settings.agents.problem.missing-prompt",
	"invalid-value": "settings.agents.problem.invalid-value",
	"reserved-value": "settings.agents.problem.reserved-value",
	"too-large": "settings.agents.problem.too-large",
	unreadable: "settings.agents.problem.unreadable",
	"name-format": "settings.agents.problem.name-format",
	"name-taken": "settings.agents.problem.name-taken",
	"round-trip": "settings.agents.problem.round-trip",
};

export function problemText(t: Translator, problem: SubagentProblem): string {
	const key = PROBLEM_TEXT[problem.code];
	return key ? t(key, { key: problem.key ?? "", value: problem.value ?? "" }) : problem.message;
}

export function loweredSettingId(
	field: SubagentLimitField,
	override: SubagentCeilingOverride | undefined,
): string | undefined {
	switch (field) {
		case "access":
			return override?.access !== undefined
				? SETTING.subagentsWorkspaceAccess.id
				: SETTING.subagentsAccess.id;
		case "spawn_depth":
			return override?.maxDepth !== undefined
				? SETTING.subagentsWorkspaceDepth.id
				: SETTING.subagentsDepth.id;
		case "background_commands":
			return override?.backgroundCommands !== undefined
				? SETTING.subagentsWorkspaceBackground.id
				: SETTING.subagentsBackground.id;
		default:
			return undefined;
	}
}

function relationText(t: Translator, entry: SubagentCatalogEntry): string[] {
	if (entry.relation === "fork") return [t("settings.subagents.forks")];
	if (entry.relation === "auto") return [t("settings.subagents.forksFromChat")];
	const workerOnly = entry.relations?.length === 1 && entry.relations[0] === "worker";
	return workerOnly ? [t("settings.subagents.workerOnly")] : [];
}

export function tierText(t: Translator, entry: SubagentCatalogEntry): string | null {
	if (entry.modelTier === "fast") return t("settings.subagents.tierFast");
	if (entry.modelTier === undefined && entry.modelVendor === undefined) return null;
	return t(
		entry.modelVendor === "other"
			? "settings.subagents.tierStrongestOther"
			: "settings.subagents.tierStrongest",
	);
}

export function capabilityLine(t: Translator, entry: SubagentCatalogEntry): string | null {
	if (entry.access === undefined) return null;
	const depth = entry.spawnDepth ?? 0;
	return [
		...relationText(t, entry),
		t(ACCESS_LABEL[entry.access]),
		depth === 0
			? t("settings.subagents.spawnsNone")
			: t("settings.subagents.spawns", { count: depth }),
		t(
			entry.backgroundCommands
				? "settings.subagents.backgroundOn"
				: "settings.subagents.backgroundOff",
		),
		...(entry.maxPerRequest !== undefined
			? [t("settings.subagents.perRequest", { count: entry.maxPerRequest })]
			: []),
	].join(" · ");
}

export function worktreeRelative(path: string, worktree: string | undefined): string | undefined {
	if (!worktree) return undefined;
	const root = worktree.endsWith("/") ? worktree : `${worktree}/`;
	return path.startsWith(root) ? path.slice(root.length) : undefined;
}
