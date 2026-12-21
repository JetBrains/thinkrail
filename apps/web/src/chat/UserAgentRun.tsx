import {
	RiArrowRightLine as ArrowRight,
	RiFileList3Line as ScrollText,
	RiStopFill as StopFill,
} from "@remixicon/react";
import type {
	SubagentCompletionDetails,
	SubagentResourceSummary,
	SubagentUserRunDetails,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { InlineButton } from "@thinkrail/ui/button";
import { createContext, useContext } from "react";
import { useChatActions } from "./ChatActions";
import { RunModelLabel } from "./ModelEffortLabel";
import { PlanCard, planRunOf } from "./PlanCard";
import { SubagentRunLine } from "./resources";

export interface UserAgentRuns {
	runOf: (childSessionId: string) => SubagentResourceSummary | undefined;
	stopping: (childSessionId: string) => boolean;
	stop: (childSessionId: string) => void;
	now: number;
}

export const UserAgentRunsContext = createContext<UserAgentRuns | null>(null);

function isLive(run: SubagentResourceSummary | undefined): boolean {
	return (
		!run?.interrupted && (run === undefined || run.status === "queued" || run.status === "running")
	);
}

export interface UserAgentRunState {
	run: SubagentResourceSummary | undefined;
	now: number;
	stopping: boolean;
	onStop: () => void;
}

export function UserAgentRunCard({
	details,
	state,
	completion,
	onOpenTranscript,
}: {
	details: SubagentUserRunDetails;
	state?: UserAgentRunState | undefined;
	completion?: SubagentCompletionDetails | undefined;
	onOpenTranscript?: (() => void) | undefined;
}) {
	const t = useT();
	const run = state?.run;
	const planRun = completion ? planRunOf(completion) : undefined;
	return (
		<div
			data-testid="user-agent-run"
			data-role="user"
			data-child-session-id={details.childSessionId}
			data-agent={details.roleName}
			className="flex justify-end"
		>
			<div className="flex w-fit max-w-[85%] flex-col gap-4 overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8">
				<span
					data-testid="user-agent-run-header"
					className="flex items-center gap-4 text-text-muted tr-text-metadata"
				>
					<span className="sr-only">
						{t("chat.userAgentRun.label", { agent: details.roleName })}
					</span>
					<span aria-hidden>{t("chat.userAgentRun.you")}</span>
					<ArrowRight aria-hidden className="size-12 shrink-0" />
					<span aria-hidden className="tr-code-text text-primary">{`@${details.roleName}`}</span>
				</span>
				<p
					data-testid="user-agent-run-task"
					className="max-h-[40vh] overflow-y-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere] tr-text-reading text-text-default"
				>
					{details.task}
				</p>
				{state || onOpenTranscript ? (
					<div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-4 border-bubble-user-border border-t pt-4">
						{state ? (
							<>
								<SubagentRunLine run={run} now={state.now} />
								<RunModelLabel model={run?.model} thinkingLevel={run?.thinkingLevel} />
							</>
						) : null}
						<span className="flex flex-1 items-center justify-end gap-4">
							{onOpenTranscript ? (
								<InlineButton
									iconLeft={ScrollText}
									data-testid="user-agent-run-open"
									onClick={onOpenTranscript}
								>
									{t("tools.agent.openTranscript")}
								</InlineButton>
							) : null}
							{state && isLive(run) ? (
								<InlineButton
									iconLeft={StopFill}
									data-testid="user-agent-run-stop"
									disabled={state.stopping}
									onClick={state.onStop}
								>
									{state.stopping ? t("resources.action.stopping") : t("resources.action.stop")}
								</InlineButton>
							) : null}
						</span>
					</div>
				) : null}
				{planRun ? <PlanCard compact run={planRun} /> : null}
			</div>
		</div>
	);
}

export function UserAgentRunTurn({
	details,
	completion,
}: {
	details: SubagentUserRunDetails;
	completion?: SubagentCompletionDetails | undefined;
}) {
	const actions = useChatActions();
	const runs = useContext(UserAgentRunsContext);
	const { childSessionId, roleName } = details;
	return (
		<UserAgentRunCard
			details={details}
			completion={completion}
			state={
				runs
					? {
							run: runs.runOf(childSessionId),
							now: runs.now,
							stopping: runs.stopping(childSessionId),
							onStop: () => runs.stop(childSessionId),
						}
					: undefined
			}
			onOpenTranscript={
				actions ? () => actions.openSubagentTranscript(childSessionId, roleName) : undefined
			}
		/>
	);
}
