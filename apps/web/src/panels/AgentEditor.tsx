import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import type {
	SubagentAccess,
	SubagentAsk,
	SubagentDraft,
	SubagentFileScope,
	SubagentProblem,
	SubagentRelation,
	ThinkingLevel,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { Input } from "@thinkrail/ui/input";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { Switch } from "@thinkrail/ui/switch";
import { Textarea } from "@thinkrail/ui/textarea";
import { type ReactNode, useState } from "react";
import { LEVEL_LABEL } from "@/chat/modelPicker";
import { SettingsChoice, SettingsDisclosure, SettingsGroup, SettingsRow } from "@/settingsKit";
import {
	KNOWN_TOOLS,
	type ModelChoice,
	modelChoice,
	NAME_ISSUE_TEXT,
	type NameIssue,
	nameList,
	problemsFor,
	problemText,
	wholeNumber,
	withField,
	withModelChoice,
} from "./agentDraft";
import { ACCESS_LABEL } from "./SubagentSettings";

const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

type AccessChoice = "inferred" | SubagentAccess;
type RelationsChoice = "any" | SubagentRelation;
type AgentsChoice = "all" | "listed";

const ASK_LABEL: Record<SubagentAsk, MessageKey> = {
	none: "settings.agents.askNone",
	parent: "settings.agents.askParent",
	user: "settings.agents.askUser",
};

function Problems({ problems }: { problems: readonly SubagentProblem[] }) {
	const t = useT();
	if (problems.length === 0) return null;
	return (
		<>
			{problems.map((problem) => (
				<span
					key={`${problem.code}:${problem.key ?? ""}:${problem.value ?? ""}`}
					data-testid="agent-field-problem"
					className="block text-feedback-error"
				>
					{problemText(t, problem)}
				</span>
			))}
		</>
	);
}

function Description({
	text,
	problems = [],
	extra,
}: {
	text?: string;
	problems?: readonly SubagentProblem[];
	extra?: ReactNode;
}) {
	if (!text && problems.length === 0 && !extra) return null;
	return (
		<>
			{text ? <span className="block">{text}</span> : null}
			{extra}
			<Problems problems={problems} />
		</>
	);
}

function NumberInput({
	label,
	value,
	readOnly,
	testId,
	onChange,
}: {
	label: string;
	value: number | undefined;
	readOnly: boolean;
	testId: string;
	onChange: (value: number | undefined) => void;
}) {
	const t = useT();
	return (
		<Input
			size="m"
			inputMode="numeric"
			className="w-80"
			aria-label={label}
			data-testid={testId}
			tabIndex={0}
			readOnly={readOnly}
			placeholder={t("settings.agents.none")}
			value={value === undefined ? "" : String(value)}
			onChange={(event) => {
				const next = wholeNumber(event.target.value);
				if (next !== null) onChange(next);
			}}
		/>
	);
}

function ListInput({
	label,
	values,
	readOnly,
	testId,
	placeholder,
	onChange,
}: {
	label: string;
	values: readonly string[] | undefined;
	readOnly: boolean;
	testId: string;
	placeholder: string;
	onChange: (values: string[] | undefined) => void;
}) {
	const joined = values?.join(", ") ?? "";
	const [text, setText] = useState<{ base: string; value: string } | null>(null);
	const shown = text && text.base === joined ? text.value : joined;
	const commit = () => {
		if (text === null) return;
		const next = nameList(text.value);
		setText(null);
		onChange(next.length > 0 ? next : undefined);
	};
	return (
		<Input
			size="m"
			className="w-full"
			aria-label={label}
			data-testid={testId}
			tabIndex={0}
			readOnly={readOnly}
			placeholder={placeholder}
			value={shown}
			onChange={(event) => setText({ base: joined, value: event.target.value })}
			onBlur={commit}
			onKeyDown={(event) => {
				if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) commit();
			}}
		/>
	);
}

function Chips({
	label,
	options,
	selected,
	readOnly,
	testId,
	onToggle,
}: {
	label: string;
	options: readonly string[];
	selected: readonly string[];
	readOnly: boolean;
	testId: string;
	onToggle: (name: string, on: boolean) => void;
}) {
	return (
		<fieldset aria-label={label} data-testid={testId} className="flex flex-wrap gap-4">
			{options.map((name) => {
				const on = selected.includes(name);
				return (
					<Button
						key={name}
						variant="outline"
						size="s"
						tabIndex={0}
						selected={on}
						aria-pressed={on}
						disabled={readOnly}
						data-testid={`${testId}-${name}`}
						onClick={() => onToggle(name, !on)}
					>
						{name}
					</Button>
				);
			})}
		</fieldset>
	);
}

function ThinkingPicker({
	value,
	readOnly,
	onChange,
}: {
	value: ThinkingLevel | undefined;
	readOnly: boolean;
	onChange: (value: ThinkingLevel | undefined) => void;
}) {
	const t = useT();
	const label = (level: ThinkingLevel | undefined) =>
		level ? t(LEVEL_LABEL[level]) : t("settings.agents.thinkingDefault");
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild disabled={readOnly}>
				<Button
					variant="outline"
					size="m"
					tabIndex={0}
					iconRight={RiArrowDownSLine}
					data-testid="agent-thinking"
					aria-label={t("settings.agents.thinkingLabel", { level: label(value) })}
				>
					{label(value)}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" data-testid="agent-thinking-menu">
				<DropdownMenuRadioGroup
					value={value ?? "default"}
					onValueChange={(next) => onChange(THINKING_LEVELS.find((level) => level === next))}
				>
					{(["default", ...THINKING_LEVELS] as const).map((level) => (
						<DropdownMenuRadioItem
							key={level}
							value={level}
							data-testid={`agent-thinking-${level}`}
							className="justify-between"
						>
							<span>{label(level === "default" ? undefined : level)}</span>
							{(value ?? "default") === level ? (
								<RiCheckLine className="size-14 shrink-0 text-primary" aria-hidden />
							) : null}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export interface AgentScopeField {
	value: SubagentFileScope;
	projectAvailable: boolean;
	onChange: (scope: SubagentFileScope) => void;
}

export interface AgentEditorProps {
	draft: SubagentDraft;
	/** Absent: the form is read-only (a built-in). */
	onChange?: ((draft: SubagentDraft) => void) | undefined;
	scope?: AgentScopeField | undefined;
	nameIssue: NameIssue | null;
	problems: readonly SubagentProblem[];
	agentNames: readonly string[];
	/** v158: offer `isolated` access (own worktree only). */
	isolated?: boolean | undefined;
}

export function AgentEditor({
	draft,
	onChange,
	scope,
	nameIssue,
	problems,
	agentNames,
	isolated = false,
}: AgentEditorProps) {
	const t = useT();
	const readOnly = onChange === undefined;
	const set = <K extends keyof SubagentDraft>(key: K, value: SubagentDraft[K] | undefined) =>
		onChange?.(withField(draft, key, value));
	const of = (...keys: string[]) => problemsFor(problems, keys);
	const model = modelChoice(draft);
	const tiered = model === "fast" || model === "strongest";
	const spawnAgents = draft.spawnAgents ?? "all";
	const listedAgents = spawnAgents === "all" ? [] : spawnAgents;
	const toolOptions = [...new Set([...KNOWN_TOOLS, ...(draft.tools ?? [])])];
	const access: AccessChoice = draft.access ?? "inferred";
	const relations: RelationsChoice =
		draft.relations?.length === 1 ? (draft.relations[0] ?? "any") : "any";
	const missingModel = model === "specific" && !draft.model?.trim();
	return (
		<>
			<SettingsGroup testId="agent-form-identity" title={t("settings.agents.group.identity")}>
				<SettingsRow
					rowId="agent-name"
					label={t("settings.agents.name")}
					description={
						<Description
							text={t("settings.agents.nameDescription")}
							problems={of("name")}
							extra={
								nameIssue ? (
									<span data-testid="agent-name-issue" className="block text-feedback-error">
										{t(NAME_ISSUE_TEXT[nameIssue], { name: draft.name.trim() })}
									</span>
								) : null
							}
						/>
					}
					control={
						<Input
							size="m"
							className="w-220"
							aria-label={t("settings.agents.name")}
							aria-invalid={nameIssue !== null || undefined}
							data-testid="agent-name"
							tabIndex={0}
							readOnly={readOnly}
							value={draft.name}
							onChange={(event) => onChange?.({ ...draft, name: event.target.value })}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-description"
					layout="stacked"
					label={t("settings.agents.description")}
					description={
						<Description text={t("settings.agents.descriptionHint")} problems={of("description")} />
					}
					control={
						<Textarea
							rows={3}
							aria-label={t("settings.agents.description")}
							data-testid="agent-description"
							tabIndex={0}
							readOnly={readOnly}
							value={draft.description}
							onChange={(event) => onChange?.({ ...draft, description: event.target.value })}
						/>
					}
				/>
				{scope ? (
					<SettingsRow
						rowId="agent-scope"
						label={t("settings.agents.scope")}
						description={t(
							scope.value === "project"
								? "settings.agents.scopeProjectDescription"
								: "settings.agents.scopePersonalDescription",
						)}
						control={
							<SettingsChoice<SubagentFileScope>
								label={t("settings.agents.scope")}
								testId="agent-scope"
								value={scope.value}
								options={[
									{
										id: "personal",
										label: t("settings.agents.group.personal"),
										testId: "agent-scope-personal",
									},
									{
										id: "project",
										label: t("settings.agents.group.project"),
										testId: "agent-scope-project",
										disabled: !scope.projectAvailable,
									},
								]}
								onSelect={scope.onChange}
							/>
						}
					/>
				) : null}
			</SettingsGroup>
			<SettingsGroup testId="agent-form-behaviour" title={t("settings.agents.group.behaviour")}>
				<SettingsRow
					rowId="agent-relation"
					label={t("settings.agents.relation")}
					description={
						<Description
							text={t("settings.agents.relationDescription")}
							problems={of("relation")}
						/>
					}
					control={
						<SettingsChoice<SubagentRelation | "auto">
							label={t("settings.agents.relation")}
							testId="agent-relation"
							disabled={readOnly}
							value={draft.relation ?? "worker"}
							options={[
								{ id: "worker" as const, label: t("settings.agents.relationWorker") },
								{ id: "fork" as const, label: t("settings.agents.relationFork") },
								{ id: "auto" as const, label: t("settings.agents.relationAuto") },
							].map((option) => ({ ...option, testId: `agent-relation-${option.id}` }))}
							onSelect={(next) => set("relation", next === "worker" ? undefined : next)}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-relations"
					label={t("settings.agents.relations")}
					description={
						<Description
							text={t("settings.agents.relationsDescription")}
							problems={of("relations")}
						/>
					}
					control={
						<SettingsChoice<RelationsChoice>
							label={t("settings.agents.relations")}
							testId="agent-relations"
							disabled={readOnly}
							value={relations}
							options={[
								{ id: "any" as const, label: t("settings.agents.relationsAny") },
								{ id: "worker" as const, label: t("settings.agents.relationsWorker") },
								{ id: "fork" as const, label: t("settings.agents.relationsFork") },
							].map((option) => ({ ...option, testId: `agent-relations-${option.id}` }))}
							onSelect={(next) => set("relations", next === "any" ? undefined : [next])}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-access"
					label={t("settings.agents.access")}
					description={
						<Description
							text={t(
								access === "inferred"
									? "settings.agents.accessInferredDescription"
									: "settings.agents.accessDescription",
							)}
							problems={of("access")}
						/>
					}
					control={
						<SettingsChoice<AccessChoice>
							label={t("settings.agents.access")}
							testId="agent-access"
							disabled={readOnly}
							value={access}
							options={[
								{ id: "inferred" as const, label: t("settings.agents.accessInferred") },
								...(isolated
									? (["read-only", "verify", "isolated", "edit"] as const)
									: (["read-only", "verify", "edit"] as const)
								).map((id) => ({
									id,
									label: t(ACCESS_LABEL[id]),
								})),
							].map((option) => ({ ...option, testId: `agent-access-${option.id}` }))}
							onSelect={(next) => set("access", next === "inferred" ? undefined : next)}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-ask"
					label={t("settings.agents.ask")}
					description={
						<Description text={t("settings.agents.askDescription")} problems={of("ask")} />
					}
					control={
						<SettingsChoice<SubagentAsk>
							label={t("settings.agents.ask")}
							testId="agent-ask"
							disabled={readOnly}
							value={draft.ask ?? "none"}
							options={(["none", "parent", "user"] as const).map((id) => ({
								id,
								label: t(ASK_LABEL[id]),
								testId: `agent-ask-${id}`,
							}))}
							onSelect={(next) => set("ask", next === "none" ? undefined : next)}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-spawn-depth"
					label={t("settings.agents.spawn")}
					description={
						<Description
							text={t("settings.agents.spawnDescription")}
							problems={of("spawn_depth")}
						/>
					}
					control={
						<NumberInput
							label={t("settings.agents.spawnDepth")}
							value={draft.spawnDepth}
							readOnly={readOnly}
							testId="agent-spawn-depth"
							onChange={(value) => set("spawnDepth", value === 0 ? undefined : value)}
						/>
					}
				/>
				{(draft.spawnDepth ?? 0) > 0 ? (
					<SettingsRow
						rowId="agent-spawn-agents"
						layout="stacked"
						label={t("settings.agents.spawnAgents")}
						description={<Description problems={of("spawn_agents")} />}
						control={
							<div className="flex flex-col gap-8">
								<SettingsChoice<AgentsChoice>
									label={t("settings.agents.spawnAgents")}
									testId="agent-spawn-agents"
									disabled={readOnly}
									value={spawnAgents === "all" ? "all" : "listed"}
									options={[
										{ id: "all" as const, label: t("settings.agents.anyAgent") },
										{ id: "listed" as const, label: t("settings.agents.onlyThese") },
									].map((option) => ({
										...option,
										testId: `agent-spawn-agents-${option.id}`,
									}))}
									onSelect={(next) => set("spawnAgents", next === "all" ? undefined : listedAgents)}
								/>
								{spawnAgents === "all" ? null : (
									<Chips
										label={t("settings.agents.spawnAgents")}
										options={[...new Set([...agentNames, ...listedAgents])]}
										selected={listedAgents}
										readOnly={readOnly}
										testId="agent-spawn-agent"
										onToggle={(name, on) =>
											set(
												"spawnAgents",
												on
													? [...listedAgents, name]
													: listedAgents.filter((candidate) => candidate !== name),
											)
										}
									/>
								)}
							</div>
						}
					/>
				) : null}
				<SettingsRow
					rowId="agent-background"
					label={t("settings.agents.background")}
					description={
						<Description
							text={t("settings.agents.backgroundDescription")}
							problems={of("background_commands")}
						/>
					}
					control={
						<Switch
							checked={draft.backgroundCommands === true}
							label={t("settings.agents.background")}
							testId="agent-background"
							tabIndex={0}
							disabled={readOnly}
							onCheckedChange={(on) => set("backgroundCommands", on ? true : undefined)}
						/>
					}
				/>
			</SettingsGroup>
			<SettingsGroup testId="agent-form-limits" title={t("settings.agents.group.limits")}>
				{(
					[
						[
							"maxTurns",
							"max_turns",
							"settings.agents.maxTurns",
							"settings.agents.maxTurnsDescription",
						],
						[
							"maxMinutes",
							"max_minutes",
							"settings.agents.maxMinutes",
							"settings.agents.maxMinutesDescription",
						],
						[
							"maxPerRequest",
							"max_per_request",
							"settings.agents.maxPerRequest",
							"settings.agents.maxPerRequestDescription",
						],
					] as const
				).map(([field, key, label, description]) => (
					<SettingsRow
						key={field}
						rowId={`agent-${key}`}
						label={t(label)}
						description={<Description text={t(description)} problems={of(key)} />}
						control={
							<NumberInput
								label={t(label)}
								value={draft[field]}
								readOnly={readOnly}
								testId={`agent-${key}`}
								onChange={(value) => set(field, value)}
							/>
						}
					/>
				))}
			</SettingsGroup>
			<SettingsGroup testId="agent-form-model" title={t("settings.agents.group.model")}>
				<SettingsRow
					rowId="agent-model"
					layout="stacked"
					label={t("settings.agents.model")}
					description={
						<Description
							text={t("settings.agents.modelDescription")}
							problems={of("model", "model_tier")}
							extra={
								missingModel ? (
									<span data-testid="agent-model-missing" className="block text-feedback-error">
										{t("settings.agents.modelMissing")}
									</span>
								) : null
							}
						/>
					}
					control={
						<div className="flex flex-col gap-8">
							<SettingsChoice<ModelChoice>
								label={t("settings.agents.model")}
								testId="agent-model-choice"
								disabled={readOnly}
								value={model}
								options={[
									{ id: "inherit" as const, label: t("settings.agents.modelInherit") },
									{ id: "fast" as const, label: t("settings.agents.modelFast") },
									{ id: "strongest" as const, label: t("settings.agents.modelStrongest") },
									{ id: "specific" as const, label: t("settings.agents.modelSpecific") },
								].map((option) => ({ ...option, testId: `agent-model-${option.id}` }))}
								onSelect={(next) => onChange?.(withModelChoice(draft, next))}
							/>
							{model === "specific" ? (
								<Input
									size="m"
									className="w-full tr-code-text-small"
									aria-label={t("settings.agents.modelRef")}
									aria-invalid={missingModel || undefined}
									data-testid="agent-model-ref"
									tabIndex={0}
									readOnly={readOnly}
									placeholder={t("settings.agents.modelRefPlaceholder")}
									value={draft.model ?? ""}
									onChange={(event) => onChange?.({ ...draft, model: event.target.value })}
								/>
							) : null}
						</div>
					}
				/>
				<SettingsRow
					rowId="agent-model-vendor"
					label={t("settings.agents.modelVendor")}
					description={
						<Description
							text={t("settings.agents.modelVendorDescription")}
							problems={of("model_vendor")}
						/>
					}
					control={
						<Switch
							checked={draft.modelVendor === "other"}
							label={t("settings.agents.modelVendor")}
							testId="agent-model-vendor"
							tabIndex={0}
							disabled={readOnly || !tiered}
							onCheckedChange={(on) => set("modelVendor", on ? "other" : undefined)}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-thinking"
					label={t("settings.agents.thinking")}
					description={
						<Description
							text={t("settings.agents.thinkingDescription")}
							problems={of("thinking")}
						/>
					}
					control={
						<ThinkingPicker
							value={draft.thinking}
							readOnly={readOnly}
							onChange={(value) => set("thinking", value)}
						/>
					}
				/>
			</SettingsGroup>
			<SettingsDisclosure
				rowId="agent-advanced"
				label={t("settings.agents.advanced")}
				summary={t("settings.agents.advancedSummary")}
				testId="agent-advanced"
				defaultExpanded={
					of(
						"tools",
						"skills",
						"inherit_project_context",
						"extensions",
						"model_invocable",
						"report",
					).length > 0
				}
			>
				<SettingsRow
					rowId="agent-tools"
					layout="stacked"
					label={t("settings.agents.tools")}
					description={
						<Description
							text={t(
								draft.tools === undefined
									? "settings.agents.toolsDefaultDescription"
									: "settings.agents.toolsDescription",
							)}
							problems={of("tools")}
						/>
					}
					control={
						<div className="flex flex-col gap-8">
							<span className="flex items-center gap-8 tr-text-ui text-text-default">
								<Switch
									checked={draft.tools === undefined}
									label={t("settings.agents.defaultTools")}
									testId="agent-tools-default"
									tabIndex={0}
									disabled={readOnly}
									onCheckedChange={(on) =>
										set("tools", on ? undefined : ["read", "grep", "find", "ls"])
									}
								/>
								{t("settings.agents.defaultTools")}
							</span>
							{draft.tools === undefined ? null : (
								<Chips
									label={t("settings.agents.tools")}
									options={toolOptions}
									selected={draft.tools}
									readOnly={readOnly}
									testId="agent-tool"
									onToggle={(name, on) =>
										set(
											"tools",
											on
												? [...(draft.tools ?? []), name]
												: (draft.tools ?? []).filter((tool) => tool !== name),
										)
									}
								/>
							)}
						</div>
					}
				/>
				<SettingsRow
					rowId="agent-skills"
					layout="stacked"
					label={t("settings.agents.skills")}
					description={
						<Description text={t("settings.agents.skillsDescription")} problems={of("skills")} />
					}
					control={
						<ListInput
							label={t("settings.agents.skills")}
							values={draft.skills}
							readOnly={readOnly}
							testId="agent-skills"
							placeholder={t("settings.agents.skillsPlaceholder")}
							onChange={(values) => set("skills", values)}
						/>
					}
				/>
				{(
					[
						[
							"inheritProjectContext",
							"inherit_project_context",
							"settings.agents.projectContext",
							"settings.agents.projectContextDescription",
						],
						[
							"extensions",
							"extensions",
							"settings.agents.extensions",
							"settings.agents.extensionsDescription",
						],
					] as const
				).map(([field, key, label, description]) => (
					<SettingsRow
						key={field}
						rowId={`agent-${key}`}
						label={t(label)}
						description={<Description text={t(description)} problems={of(key)} />}
						control={
							<Switch
								checked={draft[field] === true}
								label={t(label)}
								testId={`agent-${key}`}
								tabIndex={0}
								disabled={readOnly}
								onCheckedChange={(on) => set(field, on ? true : undefined)}
							/>
						}
					/>
				))}
				<SettingsRow
					rowId="agent-model-invocable"
					label={t("settings.agents.modelInvocable")}
					description={
						<Description
							text={t("settings.agents.modelInvocableDescription")}
							problems={of("model_invocable")}
						/>
					}
					control={
						<Switch
							checked={draft.modelInvocable !== false}
							label={t("settings.agents.modelInvocable")}
							testId="agent-model-invocable"
							tabIndex={0}
							disabled={readOnly}
							onCheckedChange={(on) => set("modelInvocable", on ? undefined : false)}
						/>
					}
				/>
				<SettingsRow
					rowId="agent-report"
					label={t("settings.agents.report")}
					description={
						<Description text={t("settings.agents.reportDescription")} problems={of("report")} />
					}
					control={
						<Switch
							checked={draft.report === "findings"}
							label={t("settings.agents.report")}
							testId="agent-report"
							tabIndex={0}
							disabled={readOnly}
							onCheckedChange={(on) => set("report", on ? "findings" : undefined)}
						/>
					}
				/>
			</SettingsDisclosure>
			<SettingsGroup testId="agent-form-prompt" title={t("settings.agents.prompt")}>
				<SettingsRow
					rowId="agent-prompt"
					layout="stacked"
					label={t("settings.agents.prompt")}
					description={
						<Description
							text={t("settings.agents.promptDescription")}
							problems={problems.filter(
								(problem) =>
									problem.code === "missing-prompt" ||
									(problem.code === "round-trip" && !problem.key),
							)}
						/>
					}
					control={
						<Textarea
							rows={14}
							aria-label={t("settings.agents.prompt")}
							data-testid="agent-prompt"
							tabIndex={0}
							readOnly={readOnly}
							className="tr-code-text-small"
							value={draft.systemPrompt}
							onChange={(event) => onChange?.({ ...draft, systemPrompt: event.target.value })}
						/>
					}
				/>
			</SettingsGroup>
		</>
	);
}
