import {
	RiArrowRightLine as ArrowRight,
	RiScales3Line as BestOf,
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiCheckboxCircleLine as Decided,
	RiEditLine as Edit,
	RiFileList2Line as PlanIcon,
	RiPlayLine as Play,
	RiFileList3Line as ScrollText,
	RiInboxArchiveLine as SetAside,
	RiRobot2Line as Worker,
	RiGitBranchLine as Worktree,
} from "@remixicon/react";
import {
	type DelegationRunDetails,
	type PlanDecision,
	type PlanDecisionDetails,
	readSubagentPlan,
	type SubagentPlan,
	type WireModel,
	type WsParams,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, IconButton, InlineButton } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { cn } from "@thinkrail/ui/utils";
import { createContext, useContext, useState } from "react";
import { useNow } from "../components/useNow";
import { fileName, relativeTime } from "../lib";
import { useChatActions } from "./ChatActions";
import { formatCost } from "./SessionStatsBar";

export interface PlanFile {
	changedAt: number;
	deleted: boolean;
}

export type PlanDecisionRequest = Omit<
	WsParams<"subagent.decidePlan">,
	"workspaceId" | "sessionId"
>;

export interface PlanWorker {
	turns?: number | undefined;
	minutes?: number | undefined;
	chatModel: WireModel | null;
	models: readonly WireModel[];
	/** v158: the worker may run in its own worktree (a chat with a project). */
	isolated?: boolean | undefined;
}

export interface PlanCards {
	decisionOf: (plan: SubagentPlan) => PlanDecisionDetails | undefined;
	fileOf: (path: string) => PlanFile | undefined;
	edit?: ((path: string) => void) | undefined;
	decide?: ((request: PlanDecisionRequest) => Promise<void>) | undefined;
	worker?: PlanWorker | undefined;
	/** v159: opens the best-of dialog with the plan as its task. */
	bestOf?: ((run: { childSessionId: string; plan: SubagentPlan }) => void) | undefined;
}

export const PlanCardsContext = createContext<PlanCards | null>(null);

export interface PlanRun {
	childSessionId: string;
	plan: SubagentPlan;
	startedBy?: "user" | undefined;
	cost: number;
}

export function planRunOf(
	details: DelegationRunDetails & { startedBy?: "user" | undefined },
): PlanRun | undefined {
	const plan = readSubagentPlan(details);
	return plan
		? {
				childSessionId: details.childSessionId,
				plan,
				startedBy: details.startedBy,
				cost: details.usage.cost,
			}
		: undefined;
}

export type PlanFreshness = "written" | "edited" | "missing";

export function planFreshness(plan: SubagentPlan, file: PlanFile | undefined): PlanFreshness {
	if (!file) return "written";
	if (file.deleted) return "missing";
	return file.changedAt > plan.writtenAt ? "edited" : "written";
}

function decisionText(t: Translator, decision: PlanDecisionDetails): string {
	switch (decision.decision) {
		case "here":
			return t("chat.planCard.decided.here");
		case "worker":
			return t("chat.planCard.decided.worker");
		case "isolated":
			return t("chat.planCard.decided.isolated");
		case "best-of":
			return t("chat.planCard.decided.bestOf");
		case "aside":
			return t("chat.planCard.decided.aside");
	}
}

function workerLabel(t: Translator, worker: PlanWorker): string {
	const { turns, minutes } = worker;
	if (turns !== undefined && minutes !== undefined)
		return t("chat.planCard.workerBudget", { turns, minutes });
	if (turns !== undefined) return t("chat.planCard.workerTurns", { turns });
	return t("chat.planCard.workerAgent");
}

function modelRef(model: WireModel): string {
	return `${model.provider}/${model.id}`;
}

function ModelChoice({
	model,
	label,
	selected,
	onSelect,
}: {
	model: WireModel;
	label: string;
	selected: boolean;
	onSelect: () => void;
}) {
	return (
		<DropdownMenuItem
			data-testid="plan-card-worker-model"
			data-model={modelRef(model)}
			data-selected={selected || undefined}
			onSelect={onSelect}
		>
			<Check aria-hidden className={cn("size-14", selected ? "text-primary" : "invisible")} />
			<span className="min-w-0 flex-1 truncate">{label}</span>
		</DropdownMenuItem>
	);
}

function WorkerAction({
	worker,
	disabled,
	pending,
	onStart,
}: {
	worker: PlanWorker;
	disabled: boolean;
	pending: PlanDecision | null;
	onStart: (model: WireModel | null, isolated: boolean) => void;
}) {
	const t = useT();
	const [chosen, setChosen] = useState<WireModel | null>(null);
	const { chatModel } = worker;
	const shown = chosen ?? chatModel;
	const others = worker.models.filter(
		(model) => !chatModel || modelRef(model) !== modelRef(chatModel),
	);
	return (
		<span className="inline-flex items-center gap-2">
			<Button
				variant="outline"
				size="m"
				iconLeft={Worker}
				loading={pending === "worker"}
				disabled={disabled}
				data-testid="plan-card-worker"
				data-model={chosen ? modelRef(chosen) : undefined}
				onClick={() => onStart(chosen, false)}
			>
				{shown
					? t("chat.planCard.withWorkerOn", { model: shown.name })
					: t("chat.planCard.withWorker")}
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger asChild disabled={disabled}>
					<IconButton
						variant="outline"
						size="m"
						icon={ChevronDown}
						label={t("chat.planCard.workerModel")}
						data-testid="plan-card-worker-menu"
					/>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" data-testid="plan-card-worker-models">
					<DropdownMenuLabel data-testid="plan-card-worker-budget">
						{workerLabel(t, worker)}
					</DropdownMenuLabel>
					{chatModel ? (
						<ModelChoice
							model={chatModel}
							label={t("chat.planCard.chatModel", { model: chatModel.name })}
							selected={chosen === null}
							onSelect={() => setChosen(null)}
						/>
					) : null}
					{others.map((model) => (
						<ModelChoice
							key={modelRef(model)}
							model={model}
							label={model.name}
							selected={chosen !== null && modelRef(chosen) === modelRef(model)}
							onSelect={() => setChosen(model)}
						/>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			{worker.isolated ? (
				<Button
					variant="outline"
					size="m"
					iconLeft={Worktree}
					loading={pending === "isolated"}
					disabled={disabled}
					data-testid="plan-card-isolated"
					data-model={chosen ? modelRef(chosen) : undefined}
					onClick={() => onStart(chosen, true)}
				>
					{t("chat.planCard.isolated")}
				</Button>
			) : null}
		</span>
	);
}

export function PlanCard({ run, compact = false }: { run: PlanRun; compact?: boolean }) {
	const t = useT();
	const cards = useContext(PlanCardsContext);
	const actions = useChatActions();
	const now = useNow();
	const [pending, setPending] = useState<PlanDecision | null>(null);
	const [failure, setFailure] = useState<string | null>(null);
	const { plan } = run;
	const decision = cards?.decisionOf(plan);
	const freshness = planFreshness(plan, cards?.fileOf(plan.path));
	const decide = cards?.decide && !decision && freshness !== "missing" ? cards.decide : undefined;
	const waiting = !decision && run.startedBy === "user";
	const busy = pending !== null;
	const choose = (choice: PlanDecision, model?: WireModel | null) => {
		if (!decide || busy) return;
		setPending(choice);
		setFailure(null);
		decide({
			childSessionId: run.childSessionId,
			planPath: plan.path,
			decision: choice,
			...(model ? { model: modelRef(model) } : {}),
		}).then(
			() => setPending(null),
			(error: unknown) => {
				setPending(null);
				setFailure(error instanceof Error ? error.message : String(error));
			},
		);
	};
	const workerSessionId = decision?.workerSessionId;
	const batchId = decision?.batchId;
	const openBatch = actions?.openBatch;
	return (
		<div
			data-testid="plan-card"
			data-plan-path={plan.path}
			data-state={decision?.decision ?? (waiting ? "waiting" : "open")}
			data-freshness={freshness}
			data-compact={compact || undefined}
			className="flex min-w-0 flex-col gap-6 rounded-md border border-border-default bg-container-elevated-bg px-12 py-8"
		>
			<div className="flex min-w-0 items-center gap-4 tr-text-metadata">
				<PlanIcon aria-hidden className="size-12 shrink-0 text-text-muted" />
				<span className="shrink-0 text-text-default">{t("chat.planCard.title")}</span>
				<span className="min-w-0 truncate tr-code-text text-text-muted" title={plan.path}>
					{fileName(plan.path)}
				</span>
				{run.cost > 0 ? (
					<span data-testid="plan-card-cost" className="ml-auto shrink-0 text-text-muted">
						{t("chat.planCard.cost", { cost: formatCost(run.cost) })}
					</span>
				) : null}
			</div>
			<p
				data-testid="plan-card-freshness"
				className={cn(
					"tr-text-metadata",
					freshness === "missing" ? "text-feedback-error" : "text-text-muted",
				)}
			>
				{freshness === "missing"
					? t("chat.planCard.missing")
					: freshness === "edited"
						? t("chat.planCard.writtenEdited", { ago: relativeTime(t, plan.writtenAt, now) })
						: t("chat.planCard.written", { ago: relativeTime(t, plan.writtenAt, now) })}
			</p>
			{decision ? (
				<p
					data-testid="plan-card-decision"
					className="flex min-w-0 flex-wrap items-center gap-4 text-text-default tr-text-metadata"
				>
					<Decided aria-hidden className="size-12 shrink-0 text-feedback-success" />
					<span>{decisionText(t, decision)}</span>
					{decision.model ? <span className="text-text-muted">{decision.model}</span> : null}
					{workerSessionId && actions ? (
						<InlineButton
							iconLeft={ScrollText}
							data-testid="plan-card-worker-transcript"
							onClick={() => actions.openSubagentTranscript(workerSessionId, "worker")}
						>
							{t("tools.agent.openTranscript")}
						</InlineButton>
					) : null}
					{batchId && openBatch ? (
						<InlineButton
							iconLeft={BestOf}
							data-testid="plan-card-batch"
							onClick={() => openBatch(batchId)}
						>
							{t("chat.batch.open")}
						</InlineButton>
					) : null}
				</p>
			) : waiting ? (
				<p data-testid="plan-card-waiting" className="text-primary tr-text-metadata">
					{t("chat.planCard.waiting")}
				</p>
			) : null}
			{compact ? null : (
				<div className="flex flex-wrap items-center gap-4">
					{decide ? (
						<>
							<Button
								variant="primary"
								size="m"
								iconLeft={Play}
								loading={pending === "here"}
								disabled={busy}
								data-testid="plan-card-here"
								onClick={() => choose("here")}
							>
								{t("chat.planCard.here")}
							</Button>
							{cards?.worker ? (
								<WorkerAction
									worker={cards.worker}
									disabled={busy}
									pending={pending}
									onStart={(model, isolated) => choose(isolated ? "isolated" : "worker", model)}
								/>
							) : null}
							{cards?.bestOf ? (
								<Button
									variant="outline"
									size="m"
									iconLeft={BestOf}
									disabled={busy}
									data-testid="plan-card-best-of"
									onClick={() =>
										cards.bestOf?.({ childSessionId: run.childSessionId, plan: run.plan })
									}
								>
									{t("chat.planCard.bestOf")}
								</Button>
							) : null}
						</>
					) : null}
					{freshness !== "missing" && cards?.edit ? (
						<Button
							variant="ghost"
							size="m"
							iconLeft={Edit}
							data-testid="plan-card-edit"
							onClick={() => cards.edit?.(plan.path)}
						>
							{t("chat.planCard.edit")}
						</Button>
					) : null}
					{decide ? (
						<Button
							variant="ghost"
							size="m"
							iconLeft={SetAside}
							loading={pending === "aside"}
							disabled={busy}
							data-testid="plan-card-aside"
							onClick={() => choose("aside")}
						>
							{t("chat.planCard.aside")}
						</Button>
					) : null}
				</div>
			)}
			{failure ? (
				<p role="alert" className="break-words text-feedback-error tr-text-metadata">
					{failure}
				</p>
			) : null}
		</div>
	);
}

function decisionTurnText(t: Translator, decision: PlanDecisionDetails): string {
	switch (decision.decision) {
		case "here":
			return t("chat.turn.planDecision.here");
		case "worker":
			return t("chat.turn.planDecision.worker");
		case "isolated":
			return t("chat.turn.planDecision.isolated");
		case "best-of":
			return t("chat.turn.planDecision.bestOf");
		case "aside":
			return t("chat.turn.planDecision.aside");
	}
}

export function PlanDecisionTurn({ details }: { details: PlanDecisionDetails }) {
	const t = useT();
	return (
		<div
			data-testid="plan-decision"
			data-role="user"
			data-decision={details.decision}
			className="flex justify-end"
		>
			<div className="flex w-fit max-w-[85%] min-w-0 items-center gap-4 overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8 tr-text-metadata">
				<span className="shrink-0 text-text-muted">{t("chat.userAgentRun.you")}</span>
				<ArrowRight aria-hidden className="size-12 shrink-0 text-text-muted" />
				<span className="shrink-0 text-text-default">{decisionTurnText(t, details)}</span>
				<span className="min-w-0 truncate tr-code-text text-text-muted" title={details.planPath}>
					{fileName(details.planPath)}
				</span>
			</div>
		</div>
	);
}
