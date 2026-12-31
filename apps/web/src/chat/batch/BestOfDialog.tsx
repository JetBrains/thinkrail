import {
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiScales3Line as Compare,
	RiFileList2Line as PlanIcon,
} from "@remixicon/react";
import { BEST_OF_CANDIDATES } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { Switch } from "@thinkrail/ui/switch";
import { Textarea } from "@thinkrail/ui/textarea";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useState } from "react";

export interface BestOfAgent {
	name: string;
	maxTurns?: number | undefined;
	/** The agent's own model pin, which every candidate runs on whatever the request names. */
	model?: BestOfModel | undefined;
}

export interface BestOfModel {
	/** `provider/id`, what the host runs the candidate on. */
	ref: string;
	name: string;
}

export type BestOfSource = { kind: "task"; task: string } | { kind: "plan"; path: string };

export interface BestOfStart {
	agent: string;
	task?: string;
	candidates: { model?: string }[];
	checks: string[];
}

export interface BestOfDialogProps {
	source: BestOfSource;
	agents: readonly BestOfAgent[];
	defaultAgent: string;
	chatModel: BestOfModel | null;
	models: readonly BestOfModel[];
	checks: readonly string[];
	onStart: (start: BestOfStart) => Promise<void>;
	onClose: () => void;
}

const CANDIDATE_COUNTS = Array.from(
	{ length: BEST_OF_CANDIDATES.max - BEST_OF_CANDIDATES.min + 1 },
	(_, index) => BEST_OF_CANDIDATES.min + index,
);
const SLOTS = ["first", "second", "third", "fourth"] as const;

function fileName(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<span className="tr-text-emphasis text-text-default">{label}</span>
			{children}
		</div>
	);
}

function CandidateRow({ index, children }: { index: number; children: ReactNode }) {
	const t = useT();
	return (
		<div className="flex min-w-0 items-center gap-8 tr-text-ui">
			<span className="w-96 shrink-0 text-text-muted">
				{t("chat.bestOf.candidate", { index: index + 1 })}
			</span>
			{children}
		</div>
	);
}

function PinnedModel({
	index,
	agent,
	model,
}: {
	index: number;
	agent: string;
	model: BestOfModel;
}) {
	const t = useT();
	return (
		<CandidateRow index={index}>
			<Button
				variant="outline"
				size="m"
				disabled
				data-testid="best-of-model"
				data-index={index}
				data-model={model.ref}
				className="min-w-0 flex-1"
			>
				<span className="min-w-0 truncate">
					{t("chat.bestOf.pinnedModel", { model: model.name, agent })}
				</span>
			</Button>
		</CandidateRow>
	);
}

function ModelMenu({
	index,
	chosen,
	chatModel,
	models,
	onChoose,
}: {
	index: number;
	chosen: string | undefined;
	chatModel: BestOfModel | null;
	models: readonly BestOfModel[];
	onChoose: (ref: string | undefined) => void;
}) {
	const t = useT();
	const options: { ref: string | undefined; label: string }[] = [
		...(chatModel
			? [{ ref: chatModel.ref, label: t("chat.bestOf.chatModel", { model: chatModel.name }) }]
			: [{ ref: undefined, label: t("chat.bestOf.agentModel") }]),
		...models
			.filter((model) => model.ref !== chatModel?.ref)
			.map((model) => ({ ref: model.ref, label: model.name })),
	];
	const shown = options.find((option) => option.ref === chosen) ?? options[0];
	return (
		<CandidateRow index={index}>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="outline"
						size="m"
						iconRight={ChevronDown}
						data-testid="best-of-model"
						data-index={index}
						data-model={chosen}
						className="min-w-0 flex-1"
					>
						<span className="min-w-0 truncate">{shown?.label}</span>
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" data-testid="best-of-models">
					{options.map((option) => (
						<DropdownMenuItem
							key={option.ref ?? ""}
							data-testid="best-of-model-option"
							data-model={option.ref}
							onSelect={() => onChoose(option.ref)}
						>
							<Check
								aria-hidden
								className={cn("size-14", option.ref === chosen ? "text-primary" : "invisible")}
							/>
							<span className="min-w-0 flex-1 truncate">{option.label}</span>
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</CandidateRow>
	);
}

export function BestOfForm({
	source,
	agents,
	defaultAgent,
	chatModel,
	models,
	checks,
	onStart,
	onClose,
}: BestOfDialogProps) {
	const t = useT();
	const [task, setTask] = useState(source.kind === "task" ? source.task : "");
	const [agent, setAgent] = useState(
		agents.some((candidate) => candidate.name === defaultAgent)
			? defaultAgent
			: (agents[0]?.name ?? defaultAgent),
	);
	const [count, setCount] = useState(3);
	const [chosen, setChosen] = useState<(string | undefined)[]>([]);
	const [selectedChecks, setSelectedChecks] = useState<readonly string[]>(checks);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const selected = agents.find((candidate) => candidate.name === agent);
	const maxTurns = selected?.maxTurns;
	const pinned = selected?.model;
	const modelOf = (index: number) =>
		pinned ? undefined : index in chosen ? chosen[index] : chatModel?.ref;
	const ready = !pending && agents.length > 0 && (source.kind === "plan" || task.trim() !== "");

	const start = () => {
		if (!ready) return;
		setPending(true);
		setError(null);
		const candidates = SLOTS.slice(0, count).map((_, index) => {
			const model = modelOf(index);
			return model ? { model } : {};
		});
		onStart({
			agent,
			...(source.kind === "task" ? { task: task.trim() } : {}),
			candidates,
			checks: checks.filter((check) => selectedChecks.includes(check)),
		}).then(
			() => setPending(false),
			(failure: unknown) => {
				setPending(false);
				setError(failure instanceof Error ? failure.message : String(failure));
			},
		);
	};

	return (
		<>
			<div className="flex min-w-0 flex-col gap-12">
				{source.kind === "task" ? (
					<Row label={t("chat.bestOf.task")}>
						<Textarea
							data-testid="best-of-task"
							aria-label={t("chat.bestOf.task")}
							value={task}
							rows={4}
							onChange={(event) => setTask(event.target.value)}
						/>
					</Row>
				) : (
					<p
						data-testid="best-of-plan"
						className="flex min-w-0 items-center gap-4 text-text-default tr-text-ui"
					>
						<PlanIcon aria-hidden className="size-14 shrink-0 text-text-muted" />
						<span className="shrink-0">{t("chat.bestOf.plan")}</span>
						<span className="min-w-0 truncate tr-code-text text-text-muted" title={source.path}>
							{fileName(source.path)}
						</span>
					</p>
				)}
				<Row label={t("chat.bestOf.agent")}>
					{agents.length === 0 ? (
						<p className="text-text-muted tr-text-metadata">{t("chat.bestOf.noAgents")}</p>
					) : (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant="outline"
									size="m"
									iconRight={ChevronDown}
									data-testid="best-of-agent"
									data-agent={agent}
									className="self-start"
								>
									{agent}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start">
								{agents.map((candidate) => (
									<DropdownMenuItem
										key={candidate.name}
										data-testid="best-of-agent-option"
										data-agent={candidate.name}
										onSelect={() => setAgent(candidate.name)}
									>
										<Check
											aria-hidden
											className={cn(
												"size-14",
												candidate.name === agent ? "text-primary" : "invisible",
											)}
										/>
										<span className="min-w-0 flex-1 truncate">{candidate.name}</span>
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</Row>
				<Row label={t("chat.bestOf.candidates")}>
					<fieldset
						aria-label={t("chat.bestOf.candidates")}
						data-testid="best-of-count"
						className="flex items-center gap-2"
					>
						{CANDIDATE_COUNTS.map((option) => (
							<ToggleSegment
								key={option}
								testid={`best-of-count-${option}`}
								label={String(option)}
								active={count === option}
								onClick={() => setCount(option)}
							/>
						))}
					</fieldset>
					<div className="flex min-w-0 flex-col gap-4">
						{SLOTS.slice(0, count).map((slot, index) =>
							pinned ? (
								<PinnedModel key={slot} index={index} agent={agent} model={pinned} />
							) : (
								<ModelMenu
									key={slot}
									index={index}
									chosen={modelOf(index)}
									chatModel={chatModel}
									models={models}
									onChoose={(ref) =>
										setChosen((current) => {
											const next = [...current];
											next[index] = ref;
											return next;
										})
									}
								/>
							),
						)}
					</div>
					<p className="text-text-muted tr-text-metadata">{t("chat.bestOf.blindHint")}</p>
				</Row>
				<Row label={t("chat.bestOf.checks")}>
					{checks.length === 0 ? (
						<p className="text-text-muted tr-text-metadata">{t("chat.bestOf.noChecks")}</p>
					) : (
						<ul className="flex min-w-0 flex-col gap-2">
							{checks.map((check) => (
								<li key={check} className="flex min-w-0 items-center gap-8">
									<Switch
										checked={selectedChecks.includes(check)}
										label={check}
										testId="best-of-check"
										data-check={check}
										onCheckedChange={(on) =>
											setSelectedChecks((current) =>
												on ? [...current, check] : current.filter((item) => item !== check),
											)
										}
									/>
									<span className="min-w-0 truncate tr-code-text-small text-text-default">
										{check}
									</span>
								</li>
							))}
						</ul>
					)}
				</Row>
				<div className="flex flex-col gap-2 text-text-muted tr-text-metadata">
					<p data-testid="best-of-cost">
						{maxTurns !== undefined
							? t("chat.bestOf.cost", { count, turns: maxTurns })
							: t("chat.bestOf.costRuns", { count })}
					</p>
					<p>{t("chat.bestOf.preparing")}</p>
				</div>
				{error ? (
					<p role="alert" className="break-words text-feedback-error tr-text-metadata">
						{error}
					</p>
				) : null}
			</div>
			<DialogFooter>
				<Button variant="outline" onClick={onClose}>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					iconLeft={Compare}
					loading={pending}
					disabled={!ready}
					data-testid="best-of-start"
					onClick={start}
				>
					{t("chat.bestOf.start", { count })}
				</Button>
			</DialogFooter>
		</>
	);
}

export function BestOfDialog(props: BestOfDialogProps) {
	const t = useT();
	return (
		<Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
			<DialogContent size="md" data-testid="best-of-dialog">
				<DialogHeader>
					<DialogTitle>{t("chat.bestOf.title")}</DialogTitle>
					<DialogDescription>{t("chat.bestOf.description")}</DialogDescription>
				</DialogHeader>
				<BestOfForm {...props} />
			</DialogContent>
		</Dialog>
	);
}
