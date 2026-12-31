import { RiArrowRightUpLine } from "@remixicon/react";
import type {
	SubagentAsk,
	SubagentLimitField,
	SubagentPreview,
	SubagentPreviewModel,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { cn } from "@thinkrail/ui/utils";
import type { ReactNode } from "react";
import { LEVEL_LABEL } from "@/chat/modelPicker";
import { SETTINGS_ROW_INSET, SettingsGroup, SettingsLine } from "@/settingsKit";
import { ACCESS_LABEL } from "./SubagentSettings";

const ASK_TEXT: Record<SubagentAsk, MessageKey> = {
	none: "settings.agents.askNone",
	parent: "settings.agents.askParent",
	user: "settings.agents.askUser",
};

function modelText(t: Translator, model: SubagentPreviewModel): string {
	if (model.kind === "parent") return t("settings.agents.effective.modelParent");
	const name = model.model ? `${model.model.provider}/${model.model.id}` : null;
	if (model.kind === "pinned") {
		if (model.problem === "missing")
			return t("settings.agents.effective.modelMissing", { model: model.ref });
		if (model.problem === "ambiguous")
			return t("settings.agents.effective.modelAmbiguous", { model: model.ref });
		return name ?? model.ref;
	}
	const tier = t(
		model.tier === "fast"
			? "settings.subagents.tierFast"
			: model.vendor === "other"
				? "settings.subagents.tierStrongestOther"
				: "settings.subagents.tierStrongest",
	);
	return name
		? t("settings.agents.effective.modelTier", { tier, model: name })
		: t("settings.agents.effective.modelTierNone", { tier });
}

function budgetText(t: Translator, preview: SubagentPreview): string {
	const parts = [
		...(preview.maxTurns !== undefined
			? [t("settings.agents.effective.turns", { count: preview.maxTurns })]
			: []),
		...(preview.maxMinutes !== undefined
			? [t("settings.agents.effective.minutes", { count: preview.maxMinutes })]
			: []),
	];
	return parts.length > 0 ? parts.join(" · ") : t("settings.agents.effective.noLimit");
}

function spawnText(t: Translator, preview: SubagentPreview): string {
	if (preview.spawnDepth === 0) return t("settings.subagents.spawnsNone");
	const levels = t("settings.subagents.spawns", { count: preview.spawnDepth });
	const agents =
		preview.spawnAgents === "all"
			? t("settings.agents.anyAgent")
			: preview.spawnAgents.length === 0
				? t("settings.agents.noAgents")
				: preview.spawnAgents.join(", ");
	return `${levels} · ${agents}`;
}

interface Line {
	id: string;
	label: MessageKey;
	value: string;
	field?: SubagentLimitField;
}

function lines(t: Translator, preview: SubagentPreview): Line[] {
	return [
		{
			id: "relation",
			label: "settings.agents.effective.relation",
			value: t(
				preview.relation === "fork"
					? "settings.subagents.forks"
					: "settings.agents.effective.worker",
			),
		},
		{
			id: "access",
			label: "settings.agents.access",
			value: t(ACCESS_LABEL[preview.access]),
			field: "access",
		},
		{ id: "ask", label: "settings.agents.ask", value: t(ASK_TEXT[preview.ask]), field: "ask" },
		{
			id: "spawn",
			label: "settings.agents.spawn",
			value: spawnText(t, preview),
			field: "spawn_depth",
		},
		{
			id: "background",
			label: "settings.agents.background",
			value: t(
				preview.backgroundCommands
					? "settings.subagents.backgroundOn"
					: "settings.subagents.backgroundOff",
			),
			field: "background_commands",
		},
		{
			id: "budget",
			label: "settings.agents.effective.budget",
			value: budgetText(t, preview),
			field: "max_turns",
		},
		{
			id: "tools",
			label: "settings.agents.tools",
			value: preview.tools ? preview.tools.join(", ") : t("settings.agents.defaultTools"),
		},
		{ id: "model", label: "settings.agents.model", value: modelText(t, preview.model) },
		{
			id: "thinking",
			label: "settings.agents.thinking",
			value: preview.thinking
				? t(LEVEL_LABEL[preview.thinking])
				: t("settings.agents.effective.thinkingDefault"),
		},
		{
			id: "peers",
			label: "settings.agents.effective.peers",
			value: t(
				preview.peers ? "settings.agents.effective.peersOn" : "settings.agents.effective.peersOff",
			),
		},
	];
}

function loweredFields(preview: SubagentPreview, line: Line): SubagentLimitField[] {
	const fields: SubagentLimitField[] =
		line.id === "budget"
			? ["max_turns", "max_minutes"]
			: line.id === "spawn"
				? ["spawn_depth", "spawn_agents"]
				: line.field
					? [line.field]
					: [];
	return preview.lowered.flatMap((value) => (fields.includes(value.field) ? [value.field] : []));
}

function LineBody({
	label,
	value,
	children,
}: {
	label: string;
	value: string;
	children?: ReactNode;
}) {
	return (
		<span className="flex min-w-0 flex-wrap items-baseline gap-x-12 gap-y-2">
			<span className="w-140 shrink-0 tr-text-metadata text-text-muted">{label}</span>
			<span className="min-w-0 flex-1 wrap-anywhere tr-text-ui text-text-default">{value}</span>
			{children}
		</span>
	);
}

export function EffectiveCapabilities({
	preview,
	loading,
	settingFor,
	onOpenSetting,
}: {
	preview: SubagentPreview | null;
	loading: boolean;
	settingFor: (field: SubagentLimitField) => string | undefined;
	onOpenSetting: (settingId: string) => void;
}) {
	const t = useT();
	return (
		<SettingsGroup
			testId="agent-effective"
			title={t("settings.agents.effective.title")}
			description={t("settings.agents.effective.description")}
		>
			{preview === null ? (
				loading ? (
					<SkeletonRows rows={4} />
				) : (
					<p
						data-testid="agent-effective-unavailable"
						className="px-8 py-8 tr-text-metadata text-text-muted"
					>
						{t("settings.agents.effective.unavailable")}
					</p>
				)
			) : (
				<div className="flex flex-col" data-testid="agent-effective-lines">
					{lines(t, preview).map((line) => {
						const lowered = loweredFields(preview, line);
						const settingId = lowered.map(settingFor).find((id) => id !== undefined);
						const body = (
							<LineBody label={t(line.label)} value={line.value}>
								{lowered.length > 0 ? (
									settingId ? (
										<Button
											variant="outline"
											tone="warning"
											size="s"
											tabIndex={0}
											iconRight={RiArrowRightUpLine}
											data-testid={`agent-lowered-${line.id}`}
											onClick={() => onOpenSetting(settingId)}
										>
											{t("settings.agents.effective.lowered")}
										</Button>
									) : (
										<span
											data-testid={`agent-lowered-${line.id}`}
											className="tr-text-metadata text-feedback-warning"
										>
											{t("settings.agents.effective.lowered")}
										</span>
									)
								) : null}
							</LineBody>
						);
						return settingId ? (
							<SettingsLine
								key={line.id}
								rowId={`agent-effective-${line.id}`}
								testId={`agent-effective-${line.id}`}
								className="py-4"
							>
								{body}
							</SettingsLine>
						) : (
							<div
								key={line.id}
								data-testid={`agent-effective-${line.id}`}
								className={cn(SETTINGS_ROW_INSET, "py-4")}
							>
								{body}
							</div>
						);
					})}
				</div>
			)}
		</SettingsGroup>
	);
}
