import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import {
	DEFAULT_CONFIG,
	initialSubagentSource,
	isThinkingLevel,
	SUBAGENT_DEFAULTS_PROTOCOL_VERSION,
	type SubagentCatalogEntry,
	type SubagentDefaultsUpdate,
	subagentRoleDefaults,
	type ThinkingLevel,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ModelEffortPicker } from "@/chat/ModelEffortPicker";
import { LEVEL_LABEL } from "@/chat/modelPicker";
import { refreshModels, useModelCatalog } from "@/chat/useModelCatalog";
import { useModelPreferences } from "@/chat/useModelPreferences";
import {
	SETTINGS_ROWS,
	SettingsGroup,
	SettingsRow,
	useSettingsDialogContainer,
} from "@/settingsKit";
import { type ModelRef, selectCatalogModel, selectPickerModels, useAppStore } from "@/store";
import { saveSettings } from "./saveSettings";
import { SETTING } from "./settingsCatalog";

export function useSubagentDefaults() {
	const t = useT();
	const supported = useAppStore(
		(s) => (s.protocolVersion ?? 0) >= SUBAGENT_DEFAULTS_PROTOCOL_VERSION,
	);
	const defaults = useAppStore((s) => s.subagentDefaults);
	const chatModel = useAppStore((s) => s.defaultModel);
	const chatEffort = useAppStore((s) => s.defaultEffort);
	const hidden = useAppStore((s) => s.hiddenModels);
	const { models, refresh, refreshing, fresh } = useModelCatalog(supported);
	const providerVersion = useAppStore((s) => s.providerVersion);
	const attempts = useRef(new Map<string, number>());
	const verify = useCallback(
		(identity: string) => {
			if (attempts.current.get(identity) === providerVersion) return;
			attempts.current.set(identity, providerVersion);
			refreshModels(false);
		},
		[providerVersion],
	);
	useEffect(() => {
		if (fresh) attempts.current.clear();
	}, [fresh]);
	const visible = selectPickerModels(models, hidden, []);
	const preferences = useModelPreferences(visible);
	const container = useSettingsDialogContainer();
	const save = (patch: SubagentDefaultsUpdate) =>
		void saveSettings({ subagentDefaults: patch }, t("settings.subagents.defaultsFailed"));
	return supported
		? {
				defaults,
				chatModel,
				chatEffort,
				models,
				fresh,
				verify,
				hidden,
				visible,
				picker: { preferences, container, refreshing, onRefresh: refresh },
				save,
			}
		: null;
}

type Controls = NonNullable<ReturnType<typeof useSubagentDefaults>>;

function ChoiceMenu<T extends string>({
	value,
	options,
	onSelect,
	testId,
	separator,
}: {
	value: T;
	options: { id: T; label: string }[];
	onSelect: (next: T) => void;
	testId: string;
	separator?: number;
}) {
	const [open, setOpen] = useState(false);
	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="m"
					tabIndex={0}
					iconRight={RiArrowDownSLine}
					data-testid={testId}
					onClick={(event) => {
						if (event.detail === 0) setOpen(true);
					}}
				>
					{options.find((option) => option.id === value)?.label}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuRadioGroup value={value}>
					{options.map(({ id, label }, index) => (
						<Fragment key={id}>
							{index === separator ? <DropdownMenuSeparator /> : null}
							<DropdownMenuRadioItem
								value={id}
								data-testid={`${testId}-${id}`}
								onSelect={() => onSelect(id)}
							>
								{label}
								{value === id ? <RiCheckLine className="ml-auto text-primary" /> : null}
							</DropdownMenuRadioItem>
						</Fragment>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function SubagentDefaultsSettings({ controls }: { controls: Controls }) {
	const t = useT();
	const { defaults, save } = controls;
	const initial = DEFAULT_CONFIG.subagentDefaults.unavailable;
	return (
		<SettingsGroup
			title={t("settings.subagents.defaults")}
			description={t("settings.subagents.defaultsDescription")}
			scope="allProjects"
			testId="subagent-defaults"
		>
			<div className={SETTINGS_ROWS} data-setting-id={SETTING.subagentDefaults.id}>
				<DefaultFields controls={controls} />
				<SettingsRow
					rowId="subagent-unavailable"
					label={t("settings.subagents.unavailable")}
					description={t("settings.subagents.unavailableDescription")}
					control={
						<ChoiceMenu
							testId="subagent-policy"
							value={defaults.unavailable}
							options={[
								{ id: "fallback", label: t("settings.subagents.fallback") },
								{ id: "stop", label: t("settings.subagents.stop") },
							]}
							onSelect={(unavailable) => save({ unavailable })}
						/>
					}
					reset={{
						changed: defaults.unavailable !== initial,
						onReset: () => save({ unavailable: initial }),
					}}
				/>
			</div>
		</SettingsGroup>
	);
}

export function DefaultFields({
	controls,
	entry,
	checkingLocks = false,
}: {
	controls: Controls;
	entry?: SubagentCatalogEntry;
	checkingLocks?: boolean;
}) {
	const t = useT();
	const { defaults, chatModel, chatEffort, models, hidden, visible, picker, save } = controls;
	const initial = entry ? initialSubagentSource(entry.name) : "parent";
	const fields = entry ? subagentRoleDefaults(defaults.roles, entry.name) : defaults.global;
	const model = fields?.model ?? initial;
	const effort = fields?.effort ?? initial;
	const alternative = entry ? "global" : "chat";
	const sources = [
		{ id: "parent", label: t("settings.subagents.parent") },
		{ id: alternative, label: t(entry ? "settings.subagents.shared" : "settings.subagents.chat") },
	] as const;
	const label = (source: "parent" | "global" | "chat") =>
		source === "parent" ? sources[0].label : sources[1].label;
	const sharedModel = model === "global" ? defaults.global.model : model;
	const ref = sharedModel === "chat" ? chatModel : sharedModel;
	const sharedEffort = effort === "global" ? defaults.global.effort : effort;
	const level = sharedEffort === "chat" ? chatEffort : sharedEffort;
	const effective = typeof ref === "object" ? ref : null;
	const live = selectCatalogModel(models, effective);
	const current = typeof model === "object" ? live : null;
	const identity = effective ? `${effective.provider}/${effective.id}` : null;
	const absent = !entry?.model && !live ? identity : null;
	const missing = absent && controls.fresh && models.length > 0;
	const { verify, fresh } = controls;
	useEffect(() => {
		if (absent && !fresh) verify(absent);
	}, [absent, fresh, verify]);
	const id = entry ? `subagent-role-${entry.name}` : "subagent-default";
	const setModel = (next: ModelRef | "parent" | "global" | "chat" | null) => {
		if (entry) {
			if (next !== "chat")
				save({ roles: { [entry.name]: { model: next === initial ? null : next } } });
		} else if (next !== "global") save({ global: { model: next === "parent" ? null : next } });
	};
	const setEffort = (next: ThinkingLevel | "parent" | "global" | "chat" | null) => {
		if (entry) {
			if (next !== "chat")
				save({ roles: { [entry.name]: { effort: next === initial ? null : next } } });
		} else if (next !== "global") save({ global: { effort: next === "parent" ? null : next } });
	};
	const pinned = t("settings.subagents.fixed");
	return (
		<>
			<SettingsRow
				nested={!!entry}
				rowId={`model-${id}`}
				testId={`${id}-model`}
				label={t("settings.subagents.model")}
				description={
					entry?.model ? (
						pinned
					) : identity ? (
						<span className={missing ? "break-all text-feedback-warning" : "break-all"}>
							{absent
								? t(missing ? "settings.subagents.missing" : "settings.subagents.unverified", {
										model: identity,
									})
								: identity}
						</span>
					) : model !== "parent" ? (
						sources[0].label
					) : undefined
				}
				control={
					entry?.model ? (
						<code className="break-all text-text-muted tr-code-text-small">{entry.model}</code>
					) : (
						<ModelEffortPicker
							{...picker}
							models={current ? selectPickerModels(models, hidden, [current]) : visible}
							current={current}
							fitContainer
							tabIndex={0}
							className="max-w-full"
							modelOnly={{
								label: typeof model === "string" ? label(model) : (current?.name ?? model.id),
								sources: sources.map((source) => ({
									...source,
									active: model === source.id,
									onSelect: () => setModel(source.id),
								})),
							}}
							onSelect={({ model: { provider, id } }) => setModel({ provider, id })}
						/>
					)
				}
				reset={
					entry?.model
						? undefined
						: { changed: fields?.model !== undefined, onReset: () => setModel(null) }
				}
			/>
			<SettingsRow
				nested={!!entry}
				rowId={`effort-${id}`}
				testId={`${id}-effort`}
				label={t("settings.subagents.thinking")}
				description={
					checkingLocks
						? undefined
						: entry?.thinking
							? pinned
							: effort === alternative
								? level && isThinkingLevel(level)
									? t(LEVEL_LABEL[level])
									: sources[0].label
								: undefined
				}
				control={
					checkingLocks ? (
						t("common.loading")
					) : entry?.thinking ? (
						<span className="tr-text-ui text-text-muted">{t(LEVEL_LABEL[entry.thinking])}</span>
					) : (
						<ChoiceMenu
							testId={`${id}-effort-choice`}
							value={effort}
							options={[
								...sources,
								...Object.keys(LEVEL_LABEL)
									.filter(isThinkingLevel)
									.map((id) => ({ id, label: t(LEVEL_LABEL[id]) })),
							]}
							separator={sources.length}
							onSelect={setEffort}
						/>
					)
				}
				reset={
					checkingLocks || entry?.thinking
						? undefined
						: { changed: fields?.effort !== undefined, onReset: () => setEffort(null) }
				}
			/>
		</>
	);
}
