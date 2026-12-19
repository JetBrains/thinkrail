import {
	type AppConfig,
	isSubagentCeilingValue,
	SUBAGENT_DEPTH,
	SUBAGENT_HOST_MAX_CONCURRENT,
	SUBAGENT_TREE_COST_USD,
	SUBAGENT_TREE_TURNS,
	type SubagentCeilingOverride,
	type SubagentCeilingPatch,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Switch } from "@thinkrail/ui/switch";
import {
	SettingsChoice,
	SettingsNumberField,
	type SettingsReset,
	SettingsRow,
} from "@/settingsKit";
import { SETTING, settingProps } from "./settingsCatalog";

export type SubagentLimits = Pick<
	AppConfig,
	| "subagentMaxDepth"
	| "subagentBackgroundCommands"
	| "subagentPeers"
	| "subagentTreeTurns"
	| "subagentTreeTurnsMax"
	| "subagentTreeCostUsd"
	| "subagentHostMaxConcurrent"
>;

export type SubagentLimitResets = Partial<Record<keyof SubagentLimits, SettingsReset>>;

type Commit = undefined | Promise<boolean>;

const turnsValue = (t: Translator, turns: number | null) =>
	turns === null
		? t("settings.subagents.treeTurnsOff")
		: t("settings.subagents.turnsValue", { count: turns });

const costValue = (t: Translator, cost: number | null) =>
	cost === null
		? t("settings.subagents.treeCostNone")
		: t("settings.subagents.usdValue", { amount: cost });

export function SubagentLimitRows({
	limits,
	resets = {},
	onChange,
}: {
	limits: SubagentLimits;
	resets?: SubagentLimitResets;
	onChange: (patch: Partial<SubagentLimits>) => Commit;
}) {
	const t = useT();
	const { subagentTreeTurns: treeTurns, subagentTreeCostUsd: treeCost } = limits;
	return (
		<>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsDepth)}
				reset={resets.subagentMaxDepth}
				control={
					<SettingsNumberField
						label={t("settings.subagents.globalDepthLabel")}
						value={limits.subagentMaxDepth}
						min={SUBAGENT_DEPTH.min}
						max={SUBAGENT_DEPTH.max}
						unit={t("settings.subagents.levelsUnit", { count: limits.subagentMaxDepth })}
						testId="subagents-depth-global-input"
						onCommit={(subagentMaxDepth) => onChange({ subagentMaxDepth })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsBackground)}
				reset={resets.subagentBackgroundCommands}
				control={
					<Switch
						checked={limits.subagentBackgroundCommands}
						label={t("settings.subagents.backgroundGlobally")}
						testId="subagents-background-global-toggle"
						tabIndex={0}
						onCheckedChange={(subagentBackgroundCommands) =>
							void onChange({ subagentBackgroundCommands })
						}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsPeers)}
				reset={resets.subagentPeers}
				control={
					<Switch
						checked={limits.subagentPeers}
						label={t("settings.subagents.peersGlobally")}
						testId="subagents-peers-global-toggle"
						tabIndex={0}
						onCheckedChange={(subagentPeers) => void onChange({ subagentPeers })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsTreeTurns)}
				reset={resets.subagentTreeTurns}
				control={
					<SettingsNumberField
						label={t("settings.subagents.treeTurnsLabel")}
						value={treeTurns}
						min={SUBAGENT_TREE_TURNS.min}
						max={SUBAGENT_TREE_TURNS.max}
						placeholder={t("settings.subagents.treeTurnsOff")}
						unit={
							treeTurns === null
								? undefined
								: t("settings.subagents.turnsUnit", { count: treeTurns })
						}
						testId="subagents-tree-turns-global-input"
						onCommit={(subagentTreeTurns) => onChange({ subagentTreeTurns })}
						onClear={() => onChange({ subagentTreeTurns: null })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsTreeTurnsMax)}
				reset={resets.subagentTreeTurnsMax}
				control={
					<SettingsNumberField
						label={t("settings.subagents.treeTurnsMaxLabel")}
						value={limits.subagentTreeTurnsMax}
						min={SUBAGENT_TREE_TURNS.min}
						max={SUBAGENT_TREE_TURNS.max}
						unit={t("settings.subagents.turnsUnit", { count: limits.subagentTreeTurnsMax })}
						testId="subagents-tree-turns-max-input"
						onCommit={(subagentTreeTurnsMax) => onChange({ subagentTreeTurnsMax })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsTreeCost)}
				reset={resets.subagentTreeCostUsd}
				control={
					<SettingsNumberField
						label={t("settings.subagents.treeCostLabel")}
						value={treeCost}
						min={SUBAGENT_TREE_COST_USD.min}
						max={SUBAGENT_TREE_COST_USD.max}
						decimals={2}
						placeholder={t("settings.subagents.treeCostNone")}
						unit={treeCost === null ? undefined : t("settings.subagents.usdUnit")}
						testId="subagents-tree-cost-global-input"
						onCommit={(subagentTreeCostUsd) => onChange({ subagentTreeCostUsd })}
						onClear={() => onChange({ subagentTreeCostUsd: null })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsHostLimit)}
				reset={resets.subagentHostMaxConcurrent}
				control={
					<SettingsNumberField
						label={t("settings.subagents.hostLimitLabel")}
						value={limits.subagentHostMaxConcurrent}
						min={SUBAGENT_HOST_MAX_CONCURRENT.min}
						max={SUBAGENT_HOST_MAX_CONCURRENT.max}
						testId="subagents-host-limit-input"
						onCommit={(subagentHostMaxConcurrent) => onChange({ subagentHostMaxConcurrent })}
					/>
				}
			/>
		</>
	);
}

type BudgetChoice = "global" | "off" | "custom";
type BackgroundChoice = "global" | "on" | "off";

function budgetChoice(value: number | false | undefined): BudgetChoice {
	if (value === undefined) return "global";
	return value === false ? "off" : "custom";
}

export function SubagentWorkspaceLimitRows({
	limits,
	override = {},
	workspaceName,
	enabled,
	onChange,
}: {
	limits: SubagentLimits;
	override?: SubagentCeilingOverride | undefined;
	workspaceName: string;
	enabled: boolean;
	onChange: (patch: SubagentCeilingPatch) => void;
}) {
	const t = useT();
	const name = workspaceName;
	const maxDepth = isSubagentCeilingValue("maxDepth", override.maxDepth)
		? override.maxDepth
		: undefined;
	const background = isSubagentCeilingValue("backgroundCommands", override.backgroundCommands)
		? override.backgroundCommands
		: undefined;
	const peers = isSubagentCeilingValue("peers", override.peers) ? override.peers : undefined;
	const treeTurns = isSubagentCeilingValue("treeTurns", override.treeTurns)
		? override.treeTurns
		: undefined;
	const treeCost = isSubagentCeilingValue("treeCostUsd", override.treeCostUsd)
		? override.treeCostUsd
		: undefined;
	const offLine = t("settings.subagents.workspaceLimitOff");
	const overridden = t("settings.subagents.workspaceOverride");
	const reset = (changed: boolean, patch: SubagentCeilingPatch): SettingsReset => ({
		changed,
		onReset: () => onChange(patch),
	});
	const backgroundState = t(
		limits.subagentBackgroundCommands
			? "settings.subagents.globalStateOn"
			: "settings.subagents.globalStateOff",
	);
	const peersState = t(
		limits.subagentPeers ? "settings.subagents.globalStateOn" : "settings.subagents.globalStateOff",
	);
	return (
		<>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsWorkspaceDepth)}
				testId="subagents-workspace-depth-row"
				description={
					enabled
						? t("settings.subagents.workspaceDepthDescription", {
								depth: limits.subagentMaxDepth,
							})
						: offLine
				}
				reset={reset(maxDepth !== undefined, { maxDepth: null })}
				control={
					<SettingsNumberField
						label={t("settings.subagents.workspaceDepthLabel", { name })}
						value={maxDepth ?? null}
						min={SUBAGENT_DEPTH.min}
						max={SUBAGENT_DEPTH.max}
						placeholder={String(limits.subagentMaxDepth)}
						disabled={!enabled}
						testId="subagents-workspace-depth-input"
						onCommit={(value) => {
							onChange({ maxDepth: value });
							return undefined;
						}}
						onClear={() => {
							onChange({ maxDepth: null });
							return undefined;
						}}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsWorkspaceBackground)}
				testId="subagents-workspace-background-row"
				description={
					!enabled
						? offLine
						: background === undefined
							? t("settings.subagents.workspaceBackgroundFollows", { state: backgroundState })
							: overridden
				}
				reset={reset(background !== undefined, { backgroundCommands: null })}
				control={
					<SettingsChoice<BackgroundChoice>
						label={t("settings.subagents.workspaceBackgroundLabel", { name })}
						testId="subagents-workspace-background-toggle"
						cost="cheap"
						disabled={!enabled}
						value={background === undefined ? "global" : background ? "on" : "off"}
						options={[
							{
								id: "global",
								label: t("settings.subagents.source.useGlobal"),
								testId: "subagents-workspace-background-global",
							},
							{
								id: "on",
								label: t("settings.subagents.overrideOn"),
								testId: "subagents-workspace-background-on",
							},
							{
								id: "off",
								label: t("settings.subagents.overrideOff"),
								testId: "subagents-workspace-background-off",
							},
						]}
						onSelect={(next) =>
							onChange({ backgroundCommands: next === "global" ? null : next === "on" })
						}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsWorkspacePeers)}
				testId="subagents-workspace-peers-row"
				description={
					!enabled
						? offLine
						: peers === undefined
							? t("settings.subagents.workspacePeersFollows", { state: peersState })
							: overridden
				}
				reset={reset(peers !== undefined, { peers: null })}
				control={
					<SettingsChoice<BackgroundChoice>
						label={t("settings.subagents.workspacePeersLabel", { name })}
						testId="subagents-workspace-peers-toggle"
						cost="cheap"
						disabled={!enabled}
						value={peers === undefined ? "global" : peers ? "on" : "off"}
						options={[
							{
								id: "global",
								label: t("settings.subagents.source.useGlobal"),
								testId: "subagents-workspace-peers-global",
							},
							{
								id: "on",
								label: t("settings.subagents.overrideOn"),
								testId: "subagents-workspace-peers-on",
							},
							{
								id: "off",
								label: t("settings.subagents.overrideOff"),
								testId: "subagents-workspace-peers-off",
							},
						]}
						onSelect={(next) => onChange({ peers: next === "global" ? null : next === "on" })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsWorkspaceTreeTurns)}
				testId="subagents-workspace-tree-turns-row"
				description={
					!enabled
						? offLine
						: treeTurns === undefined
							? t("settings.subagents.workspaceTreeTurnsFollows", {
									budget: turnsValue(t, limits.subagentTreeTurns),
								})
							: overridden
				}
				reset={reset(treeTurns !== undefined, { treeTurns: null })}
				control={
					<span className="flex flex-wrap items-start justify-end gap-8">
						<SettingsChoice<BudgetChoice>
							label={t("settings.subagents.workspaceTreeTurnsLabel", { name })}
							testId="subagents-workspace-tree-turns-toggle"
							cost="cheap"
							disabled={!enabled}
							value={budgetChoice(treeTurns)}
							options={[
								{
									id: "global",
									label: t("settings.subagents.source.useGlobal"),
									testId: "subagents-workspace-tree-turns-global",
								},
								{
									id: "off",
									label: t("settings.subagents.treeTurnsOff"),
									testId: "subagents-workspace-tree-turns-off",
								},
								{
									id: "custom",
									label: t("settings.subagents.workspaceBudgetCustom"),
									testId: "subagents-workspace-tree-turns-custom",
								},
							]}
							onSelect={(next) =>
								onChange({
									treeTurns:
										next === "global"
											? null
											: next === "off"
												? false
												: (limits.subagentTreeTurns ?? SUBAGENT_TREE_TURNS.default),
								})
							}
						/>
						{typeof treeTurns === "number" ? (
							<SettingsNumberField
								label={t("settings.subagents.workspaceTreeTurnsInput", { name })}
								value={treeTurns}
								min={SUBAGENT_TREE_TURNS.min}
								max={SUBAGENT_TREE_TURNS.max}
								unit={t("settings.subagents.turnsUnit", { count: treeTurns })}
								disabled={!enabled}
								testId="subagents-workspace-tree-turns-input"
								onCommit={(value) => {
									onChange({ treeTurns: value });
									return undefined;
								}}
							/>
						) : null}
					</span>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsWorkspaceTreeCost)}
				testId="subagents-workspace-tree-cost-row"
				description={
					!enabled
						? offLine
						: treeCost === undefined
							? t("settings.subagents.workspaceTreeCostFollows", {
									cap: costValue(t, limits.subagentTreeCostUsd),
								})
							: overridden
				}
				reset={reset(treeCost !== undefined, { treeCostUsd: null })}
				control={
					<span className="flex flex-wrap items-start justify-end gap-8">
						<SettingsChoice<BudgetChoice>
							label={t("settings.subagents.workspaceTreeCostLabel", { name })}
							testId="subagents-workspace-tree-cost-toggle"
							cost="cheap"
							disabled={!enabled}
							value={budgetChoice(treeCost)}
							options={[
								{
									id: "global",
									label: t("settings.subagents.source.useGlobal"),
									testId: "subagents-workspace-tree-cost-global",
								},
								{
									id: "off",
									label: t("settings.subagents.treeCostNone"),
									testId: "subagents-workspace-tree-cost-off",
								},
								{
									id: "custom",
									label: t("settings.subagents.workspaceBudgetCustom"),
									testId: "subagents-workspace-tree-cost-custom",
								},
							]}
							onSelect={(next) =>
								onChange({
									treeCostUsd:
										next === "global"
											? null
											: next === "off"
												? false
												: (limits.subagentTreeCostUsd ?? 1),
								})
							}
						/>
						{typeof treeCost === "number" ? (
							<SettingsNumberField
								label={t("settings.subagents.workspaceTreeCostInput", { name })}
								value={treeCost}
								min={SUBAGENT_TREE_COST_USD.min}
								max={SUBAGENT_TREE_COST_USD.max}
								decimals={2}
								unit={t("settings.subagents.usdUnit")}
								disabled={!enabled}
								testId="subagents-workspace-tree-cost-input"
								onCommit={(value) => {
									onChange({ treeCostUsd: value });
									return undefined;
								}}
							/>
						) : null}
					</span>
				}
			/>
		</>
	);
}
