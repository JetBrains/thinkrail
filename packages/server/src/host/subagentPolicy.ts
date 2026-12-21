import {
	type AppConfig,
	DEFAULT_CONFIG,
	isSubagentAccess,
	isSubagentCeilingValue,
	isSubagentDepth,
	isSubagentMaxConcurrent,
	isSubagentTreeCostUsd,
	isSubagentTreeTurns,
	isSubagentTreeTurnsMax,
	SUBAGENT_MAX_CONCURRENT,
	type SubagentCeiling,
	type SubagentCeilingOverride,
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
	| "subagentPeers"
	| "subagentTreeTurns"
	| "subagentTreeTurnsMax"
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
	const field = <K extends keyof SubagentCeilingOverride>(
		key: K,
		global: Exclude<SubagentCeilingOverride[K], undefined>,
	) => {
		const value = override[key];
		return isSubagentCeilingValue(key, value) ? value : global;
	};
	const offWhenFalse = (value: number | false | null | undefined) =>
		value === false ? null : (value ?? null);
	const treeTurns = offWhenFalse(
		isSubagentCeilingValue("treeTurns", override.treeTurns)
			? override.treeTurns
			: valid(config.subagentTreeTurns, isSubagentTreeTurns, DEFAULT_CONFIG.subagentTreeTurns),
	);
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
		peers: field(
			"peers",
			typeof config.subagentPeers === "boolean"
				? config.subagentPeers
				: DEFAULT_CONFIG.subagentPeers,
		),
		treeTurns,
		treeTurnsMax: Math.max(
			valid(
				config.subagentTreeTurnsMax,
				isSubagentTreeTurnsMax,
				DEFAULT_CONFIG.subagentTreeTurnsMax,
			),
			treeTurns ?? 0,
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
