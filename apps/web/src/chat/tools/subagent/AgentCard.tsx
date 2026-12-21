import {
	RiRobotLine as Bot,
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
	RiLoader4Line as Loader2,
	RiTeamLine,
	RiFileList3Line as ScrollText,
} from "@remixicon/react";
import { readSubagentReviewLoop } from "@thinkrail/contracts";
import { resultText, strArg, type ToolRenderProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { useContext } from "react";
import { useChatActions } from "../../ChatActions";
import { useFold } from "../../foldState";
import { Markdown } from "../../Markdown";
import { RunModelLabel } from "../../ModelEffortLabel";
import { PlanCard, planRunOf } from "../../PlanCard";
import { ReviewLoopStrip } from "../../ReviewLoopStrip";
import { IsolatedChanges } from "../../resources";
import { IsolatedChangesContext } from "../../useIsolatedChanges";
import { Collapsible, countLines } from "../Collapsible";
import { isTerminalRunStatus, readRunDetails, runCounters } from "./runDetails";

function startedPeer(result: unknown): { sessionId: string; title: string } | undefined {
	if (!result || typeof result !== "object" || !("details" in result)) return undefined;
	const details: unknown = result.details;
	const peer: unknown =
		details && typeof details === "object" ? Reflect.get(details, "peer") : undefined;
	if (!peer || typeof peer !== "object") return undefined;
	const sessionId: unknown = Reflect.get(peer, "sessionId");
	const title: unknown = Reflect.get(peer, "title");
	return typeof sessionId === "string" && typeof title === "string"
		? { sessionId, title }
		: undefined;
}

export function AgentCard({ toolCallId, args, result, status }: ToolRenderProps) {
	const t = useT();
	const actions = useChatActions();
	const details = readRunDetails(result);
	const planRun = details ? planRunOf(details) : undefined;
	const reviewLoop = details ? readSubagentReviewLoop(details) : undefined;
	const role = details?.roleName ?? strArg(args, "subagent_type");
	const task = details?.task || strArg(args, "task");
	const terminal = details !== undefined && isTerminalRunStatus(details.status);
	const backgroundAck = args.run_in_background === true && details !== undefined && !terminal;
	const counters = details ? runCounters(t, details, "split") : [];
	const output = resultText(result);
	const peer = startedPeer(result);
	const [reportOpen, toggleReport, reportToggleRef] = useFold(`${toolCallId}:report`, false);
	const isolatedChanges = useContext(IsolatedChangesContext);
	const runSummary = details?.childSessionId
		? isolatedChanges?.summaryOf(details.childSessionId)
		: undefined;
	const isolated = runSummary ? isolatedChanges?.controlsFor(runSummary) : undefined;

	return (
		<div data-testid="tool-agent" data-chat-fold-root className="flex flex-col gap-4">
			<div className="flex items-center gap-4 tr-text-metadata">
				<Bot className="size-12 shrink-0 text-text-muted" />
				<span className="shrink-0 text-primary">{role || t("tools.agent.fallbackRole")}</span>
				{details?.childSessionId ? (
					<span className="min-w-0 truncate text-text-muted" title={details.childSessionId}>
						{details.childSessionId}
					</span>
				) : null}
			</div>
			{task ? (
				<Collapsible id={`${toolCallId}:task`} lines={countLines(task)}>
					<div className="whitespace-pre-wrap break-words text-text-muted tr-text-metadata">
						{task}
					</div>
				</Collapsible>
			) : null}
			{status === "running" ? (
				details?.status === "queued" ? (
					<span className="text-text-muted tr-text-metadata">{t("tools.agent.queued")}</span>
				) : (
					<span
						data-testid="agent-activity"
						className="flex items-center gap-4 text-text-muted tr-text-metadata"
					>
						<Loader2 className="size-12 shrink-0 animate-spin motion-reduce:animate-none" />
						<span className="min-w-0 truncate">
							{details?.activity ?? t("tools.agent.working")}
						</span>
					</span>
				)
			) : null}
			{details?.model || counters.length > 0 ? (
				<span className="flex min-w-0 items-center gap-4 text-text-muted tr-text-metadata">
					<RunModelLabel model={details?.model} thinkingLevel={details?.thinkingLevel} />
					{details?.model && counters.length > 0 ? <span aria-hidden>·</span> : null}
					{counters.length > 0 ? (
						<span className="min-w-0 truncate">{counters.join(" · ")}</span>
					) : null}
				</span>
			) : null}
			{status === "error" ? (
				<pre className="overflow-auto whitespace-pre-wrap px-8 py-4 text-feedback-error tr-code-text">
					{output}
				</pre>
			) : backgroundAck ? (
				<span className="text-text-muted tr-text-metadata italic">
					{t("tools.agent.background")}
				</span>
			) : status === "done" && !terminal ? (
				<span className="whitespace-pre-wrap text-text-muted tr-text-metadata">{output}</span>
			) : status === "done" && output ? (
				<div className="flex flex-col gap-4">
					<button
						ref={reportToggleRef}
						type="button"
						data-testid="agent-report-toggle"
						aria-expanded={reportOpen}
						onClick={toggleReport}
						className="flex items-center gap-4 self-start text-primary tr-text-metadata hover:underline"
					>
						{reportOpen ? (
							<ChevronDown className="size-16 shrink-0" />
						) : (
							<ChevronRight className="size-16 shrink-0" />
						)}
						{t("tools.agent.report")}
					</button>
					{reportOpen ? (
						<div data-testid="agent-report">
							<Markdown text={output} />
						</div>
					) : null}
				</div>
			) : null}
			{isolated ? <IsolatedChanges variant="card" {...isolated} /> : null}
			{planRun ? <PlanCard run={planRun} /> : null}
			{reviewLoop ? <ReviewLoopStrip loop={reviewLoop} /> : null}
			{peer && actions?.openChat ? (
				<button
					type="button"
					data-testid="agent-open-peer"
					onClick={() => actions.openChat?.(peer.sessionId)}
					className="flex items-center gap-4 self-start text-primary tr-text-metadata hover:underline"
				>
					<RiTeamLine className="size-12 shrink-0" />
					{t("tools.agent.openPeer", { title: peer.title })}
				</button>
			) : null}
			{actions && details?.childSessionId ? (
				<button
					type="button"
					data-testid="agent-open-transcript"
					onClick={() => actions.openSubagentTranscript(details.childSessionId, details.roleName)}
					className="flex items-center gap-4 self-start text-primary tr-text-metadata hover:underline"
				>
					<ScrollText className="size-12 shrink-0" />
					{t("tools.agent.openTranscript")}
				</button>
			) : null}
		</div>
	);
}
