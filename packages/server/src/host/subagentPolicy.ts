import {
	type AppConfig,
	DEFAULT_CONFIG,
	isSubagentAccess,
	isSubagentCeilingValue,
	isSubagentDepth,
	isSubagentMaxConcurrent,
	isSubagentTreeCostUsd,
	isSubagentTreeTurns,
	SUBAGENT_MAX_CONCURRENT,
	type SubagentCeiling,
	type Workspace,
} from "@thinkrail/contracts";

export function resolveSubagentsEnabled(
	globalDefault: boolean,
	workspace: Pick<Workspace, "subagentsOverride"> | undefined,
): boolean {
	if (!workspace) return false;
	if (workspace.subagentsOverride === "on") return true;
	if (workspace.subagentsOverride === "off") return false;
	return globalDefault;
}

export function resolveSubagentMaxConcurrent(
	globalDefault: number,
	workspace: Pick<Workspace, "subagentMaxConcurrentOverride"> | undefined,
): number {
	const override = workspace?.subagentMaxConcurrentOverride;
	if (isSubagentMaxConcurrent(override)) return override;
	return isSubagentMaxConcurrent(globalDefault) ? globalDefault : SUBAGENT_MAX_CONCURRENT.default;
}

type CeilingSettings = Pick<
	AppConfig,
	| "subagentAccess"
	| "subagentMaxDepth"
	| "subagentBackgroundCommands"
	| "subagentTreeTurns"
	| "subagentTreeCostUsd"
>;

function valid<T>(value: unknown, check: (candidate: unknown) => candidate is T, fallback: T): T {
	return check(value) ? value : fallback;
}

export function resolveSubagentCeiling(
	config: CeilingSettings,
	workspace: Pick<Workspace, "subagentCeilingOverride"> | undefined,
): SubagentCeiling {
	const override = workspace?.subagentCeilingOverride ?? {};
	const field = <K extends keyof SubagentCeiling>(key: K, global: SubagentCeiling[K]) =>
		isSubagentCeilingValue(key, override[key]) ? override[key] : global;
	const offWhenFalse = (value: number | false | null | undefined) =>
		value === false ? null : (value ?? null);
	return {
		access: field(
			"access",
			valid(config.subagentAccess, isSubagentAccess, DEFAULT_CONFIG.subagentAccess),
		),
		maxDepth: field(
			"maxDepth",
			valid(config.subagentMaxDepth, isSubagentDepth, DEFAULT_CONFIG.subagentMaxDepth),
		),
		backgroundCommands: field(
			"backgroundCommands",
			typeof config.subagentBackgroundCommands === "boolean"
				? config.subagentBackgroundCommands
				: DEFAULT_CONFIG.subagentBackgroundCommands,
		),
		treeTurns: offWhenFalse(
			isSubagentCeilingValue("treeTurns", override.treeTurns)
				? override.treeTurns
				: valid(config.subagentTreeTurns, isSubagentTreeTurns, DEFAULT_CONFIG.subagentTreeTurns),
		),
		treeCostUsd: offWhenFalse(
			isSubagentCeilingValue("treeCostUsd", override.treeCostUsd)
				? override.treeCostUsd
				: valid(
						config.subagentTreeCostUsd,
						isSubagentTreeCostUsd,
						DEFAULT_CONFIG.subagentTreeCostUsd,
					),
		),
	};
}
