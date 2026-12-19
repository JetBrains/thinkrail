import {
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiSparkling2Line as Sparkles,
} from "@remixicon/react";
import {
	type AppConfig,
	type SubagentAdvisorModel,
	type SubagentTierModel,
	sameModel,
	type WireModel,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import {
	COMMAND_PICKER,
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@thinkrail/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { useState } from "react";
import { ProviderGlyph } from "@/chat/ProviderGlyph";
import { SettingsGroup, type SettingsReset, SettingsRow } from "@/settingsKit";
import { SETTING, settingProps } from "./settingsCatalog";

export type SubagentModels = Pick<
	AppConfig,
	"subagentStrongestModel" | "subagentFastModel" | "subagentAdvisorModel"
>;

export type SubagentModelResets = Partial<Record<keyof SubagentModels, SettingsReset>>;

interface AutoOption<T extends string> {
	id: T;
	label: MessageKey;
	detail: MessageKey;
}

const STRONGEST_AUTO: AutoOption<"auto">[] = [
	{
		id: "auto",
		label: "settings.subagents.modelAuto",
		detail: "settings.subagents.modelAutoStrongestDetail",
	},
];
const FAST_AUTO: AutoOption<"auto">[] = [
	{
		id: "auto",
		label: "settings.subagents.modelAuto",
		detail: "settings.subagents.modelAutoFastDetail",
	},
];
const ADVISOR_AUTO: AutoOption<Exclude<SubagentAdvisorModel, WireModel>>[] = [
	{
		id: "strongest-other-provider",
		label: "settings.subagents.modelOtherProvider",
		detail: "settings.subagents.modelOtherProviderDetail",
	},
	{
		id: "strongest-same-provider",
		label: "settings.subagents.modelSameProvider",
		detail: "settings.subagents.modelSameProviderDetail",
	},
];

function byProvider(models: readonly WireModel[]): [string, WireModel[]][] {
	const groups = new Map<string, WireModel[]>();
	for (const model of models)
		groups.set(model.provider, [...(groups.get(model.provider) ?? []), model]);
	return [...groups];
}

export function SubagentModelPicker<T extends string>({
	label,
	testId,
	models,
	value,
	autoOptions,
	container = null,
	onChange,
}: {
	label: string;
	testId: string;
	models: readonly WireModel[];
	value: T | WireModel;
	autoOptions: readonly AutoOption<T>[];
	container?: HTMLElement | null | undefined;
	onChange: (value: T | WireModel) => void;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const chosen = typeof value === "object" ? value : null;
	const auto = autoOptions.find((option) => option.id === value);
	const listed = chosen ? (models.find((model) => sameModel(model, chosen)) ?? chosen) : null;
	const pick = (next: T | WireModel) => {
		onChange(next);
		setOpen(false);
	};
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				data-testid={testId}
				data-open={open}
				aria-label={label}
				tabIndex={0}
				className="flex h-32 min-w-0 max-w-full items-center gap-8 rounded-sm px-8 text-text-default tr-text-ui transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[open=true]:bg-control-bg-selected"
			>
				{listed ? (
					<ProviderGlyph provider={listed.provider} className="size-14 text-text-muted" />
				) : (
					<Sparkles className="size-14 shrink-0 text-text-muted" />
				)}
				<span className="truncate">{listed ? listed.name : auto ? t(auto.label) : ""}</span>
				<ChevronDown className="size-14 shrink-0 text-text-muted" />
			</PopoverTrigger>
			<PopoverContent
				align="start"
				container={container ?? null}
				{...(container ? { collisionBoundary: container } : {})}
				className="flex w-384 flex-col p-0"
			>
				<Command label={t("settings.subagents.modelSearch")} className={COMMAND_PICKER}>
					<CommandInput placeholder={t("settings.subagents.modelSearch")} />
					<CommandList>
						<CommandEmpty>{t("settings.subagents.modelNoMatch")}</CommandEmpty>
						<CommandGroup>
							{autoOptions.map((option) => (
								<CommandItem
									key={option.id}
									value={`auto:${option.id}`}
									keywords={[t(option.label)]}
									data-testid={`${testId}-${option.id}`}
									onSelect={() => pick(option.id)}
									className="min-h-panel-two-line-row gap-8"
								>
									<span className="flex w-14 shrink-0 justify-center">
										{option.id === value ? <Check className="size-14 text-primary" /> : null}
									</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<span>{t(option.label)}</span>
										<span className="truncate text-text-muted tr-text-metadata">
											{t(option.detail)}
										</span>
									</span>
								</CommandItem>
							))}
						</CommandGroup>
						{byProvider(models).map(([provider, group]) => (
							<CommandGroup key={provider} heading={provider}>
								{group.map((model) => (
									<CommandItem
										key={`${model.provider}/${model.id}`}
										value={`${model.provider}/${model.id}`}
										keywords={[model.name, model.id, model.provider]}
										data-testid={`${testId}-option`}
										data-model={`${model.provider}/${model.id}`}
										onSelect={() => pick(model)}
									>
										<span className="flex w-14 shrink-0 justify-center">
											{chosen && sameModel(model, chosen) ? (
												<Check className="size-14 text-primary" />
											) : null}
										</span>
										<ProviderGlyph provider={model.provider} className="size-14 text-text-muted" />
										<span className="truncate">{model.name}</span>
									</CommandItem>
								))}
							</CommandGroup>
						))}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}

export function SubagentModelGroup({
	models,
	values,
	resets = {},
	container,
	onChange,
}: {
	models: readonly WireModel[];
	values: SubagentModels;
	resets?: SubagentModelResets;
	container?: HTMLElement | null | undefined;
	onChange: (patch: Partial<SubagentModels>) => void;
}) {
	const t = useT();
	return (
		<SettingsGroup
			testId="subagents-models"
			title={t("settings.subagents.modelsGroup")}
			description={t("settings.subagents.modelsDescription")}
		>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsStrongestModel)}
				reset={resets.subagentStrongestModel}
				control={
					<SubagentModelPicker<"auto">
						label={t("settings.subagents.strongestModelLabel")}
						testId="subagents-strongest-model"
						models={models}
						value={values.subagentStrongestModel}
						autoOptions={STRONGEST_AUTO}
						container={container}
						onChange={(subagentStrongestModel: SubagentTierModel) =>
							onChange({ subagentStrongestModel })
						}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsFastModel)}
				reset={resets.subagentFastModel}
				control={
					<SubagentModelPicker<"auto">
						label={t("settings.subagents.fastModelLabel")}
						testId="subagents-fast-model"
						models={models}
						value={values.subagentFastModel}
						autoOptions={FAST_AUTO}
						container={container}
						onChange={(subagentFastModel: SubagentTierModel) => onChange({ subagentFastModel })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.subagentsAdvisorModel)}
				reset={resets.subagentAdvisorModel}
				control={
					<SubagentModelPicker<Exclude<SubagentAdvisorModel, WireModel>>
						label={t("settings.subagents.advisorModelLabel")}
						testId="subagents-advisor-model"
						models={models}
						value={values.subagentAdvisorModel}
						autoOptions={ADVISOR_AUTO}
						container={container}
						onChange={(subagentAdvisorModel: SubagentAdvisorModel) =>
							onChange({ subagentAdvisorModel })
						}
					/>
				}
			/>
		</SettingsGroup>
	);
}
