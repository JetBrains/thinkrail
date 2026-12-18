import {
	RiCheckboxCircleLine,
	RiGitClosePullRequestLine,
	RiGitMergeLine,
	RiGitPrDraftLine,
	RiGitPullRequestLine,
	RiIndeterminateCircleLine,
	RiRecordCircleLine,
} from "@remixicon/react";
import type { IssueReference } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { useEffect, useRef } from "react";
import type { ReferenceProblem } from "./referenceSearch";

const STATES = {
	"issue-open": {
		Icon: RiRecordCircleLine,
		tone: "text-feedback-success",
		label: "chat.composer.reference.issueOpen",
	},
	"issue-closed": {
		Icon: RiCheckboxCircleLine,
		tone: "text-primary",
		label: "chat.composer.reference.issueClosed",
	},
	"issue-not-planned": {
		Icon: RiIndeterminateCircleLine,
		tone: "text-text-subtle",
		label: "chat.composer.reference.issueNotPlanned",
	},
	"pull-open": {
		Icon: RiGitPullRequestLine,
		tone: "text-feedback-success",
		label: "chat.composer.reference.prOpen",
	},
	"pull-draft": {
		Icon: RiGitPrDraftLine,
		tone: "text-text-subtle",
		label: "chat.composer.reference.prDraft",
	},
	"pull-merged": {
		Icon: RiGitMergeLine,
		tone: "text-primary",
		label: "chat.composer.reference.prMerged",
	},
	"pull-closed": {
		Icon: RiGitClosePullRequestLine,
		tone: "text-feedback-error",
		label: "chat.composer.reference.prClosed",
	},
} as const;

function stateOf(reference: IssueReference): keyof typeof STATES {
	if (reference.kind === "issue") {
		if (reference.state === "open") return "issue-open";
		return reference.notPlanned ? "issue-not-planned" : "issue-closed";
	}
	if (reference.state === "open") return reference.draft ? "pull-draft" : "pull-open";
	return reference.state === "merged" ? "pull-merged" : "pull-closed";
}

function Row({
	reference,
	active,
	onPick,
	onHover,
}: {
	reference: IssueReference;
	active: boolean;
	onPick: () => void;
	onHover: () => void;
}) {
	const t = useT();
	const ref = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (active) ref.current?.scrollIntoView({ block: "nearest" });
	}, [active]);
	const state = stateOf(reference);
	const { Icon, tone, label } = STATES[state];
	return (
		<button
			ref={ref}
			type="button"
			data-testid="reference-item"
			data-state={state}
			onMouseDown={(event) => event.preventDefault()}
			onMouseEnter={onHover}
			onClick={onPick}
			className={cn(
				"flex min-h-menu-row w-full items-center gap-8 rounded-sm px-8 text-left tr-text-ui focus-visible:focus-ring-inset",
				active ? "bg-control-bg-selected text-text-default" : "text-text-muted",
			)}
		>
			<Icon role="img" aria-label={t(label)} className={cn("size-14 shrink-0", tone)} />
			<span className="shrink-0 text-text-subtle tabular-nums">
				{t("chat.composer.reference.number", { number: reference.number })}
			</span>
			<span className="truncate">{reference.title}</span>
		</button>
	);
}

export function ReferenceMenu({
	references,
	problem,
	activeIndex,
	onPick,
	onHover,
	onRetry,
	className,
}: {
	references: readonly IssueReference[];
	problem: ReferenceProblem | null;
	activeIndex: number;
	onPick: (index: number) => void;
	onHover: (index: number) => void;
	onRetry: () => void;
	className?: string;
}) {
	const t = useT();
	return (
		<div
			data-testid="reference-menu"
			className={cn(
				"max-h-[40vh] w-[min(36rem,90%)] overflow-y-auto rounded-md border border-border-default bg-container-elevated-bg p-4 shadow-[var(--shadow-md)]",
				className,
			)}
		>
			{problem ? (
				<div
					data-testid="reference-unavailable"
					data-reason={problem}
					className="flex flex-col items-start gap-8 px-8 py-8"
				>
					<p className="text-text-default tr-text-ui">
						{problem === "missing"
							? t("chat.composer.reference.ghMissing")
							: problem === "unauthenticated"
								? t("chat.composer.reference.ghSignedOut")
								: t("chat.composer.reference.failed")}
					</p>
					{problem === "failed" ? (
						<Button
							variant="outline"
							size="s"
							data-testid="reference-retry"
							onMouseDown={(event) => event.preventDefault()}
							onClick={onRetry}
						>
							{t("chat.composer.reference.retry")}
						</Button>
					) : (
						<p className="text-text-muted tr-text-metadata">
							{t("chat.composer.reference.integrations")}
						</p>
					)}
				</div>
			) : (
				references.map((reference, index) => (
					<Row
						key={reference.url}
						reference={reference}
						active={index === activeIndex}
						onPick={() => onPick(index)}
						onHover={() => onHover(index)}
					/>
				))
			)}
		</div>
	);
}
