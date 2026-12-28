import type { ContextUsage, ThinkingLevel } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import { useEffect, useState } from "react";
import { RunningIcon } from "@/components/RunningIcon";
import { LEVEL_LABEL } from "./modelPicker";
import { lastNonNoticeTurn } from "./roundCloser";
import type { TurnDividerData } from "./rows";
import { contextPart, formatElapsed } from "./SessionStatsBar";
import { roundStatus } from "./turns";
import type { ChatTurn, ToolResultState } from "./types";

export type StreamPhase =
	| "working"
	| "thinking"
	| "running-tool"
	| "writing"
	| "compacting"
	| "retrying"
	| "awaiting"
	| "waiting-subagents";

type RetryTurn = Extract<ChatTurn, { kind: "retry" }>;

export interface StreamStatus {
	phase: StreamPhase;
	toolName?: string;
	retry?: Pick<RetryTurn, "source" | "attempt" | "maxAttempts">;
	startedAt?: number;
}

const SUBAGENT_TOOL = "Agent";

export function streamStatus(
	turns: readonly ChatTurn[],
	currentAssistantId: string | null,
	awaiting = false,
	toolResults: Readonly<Record<string, ToolResultState>> = {},
): StreamStatus {
	if (awaiting) return { phase: "awaiting" };
	const lastTurn = lastNonNoticeTurn(turns);
	if (lastTurn?.kind === "compaction" && lastTurn.status === "running")
		return { phase: "compacting" };
	if (lastTurn?.kind === "retry") {
		const { source, attempt, maxAttempts } = lastTurn;
		return { phase: "retrying", retry: { source, attempt, maxAttempts } };
	}
	const active =
		turns.find(
			(t): t is Extract<ChatTurn, { kind: "assistant" }> =>
				t.kind === "assistant" && t.id === currentAssistantId,
		) ?? (currentAssistantId == null && lastTurn?.kind === "assistant" ? lastTurn : undefined);
	const last = active?.message.content.at(-1);
	if (!last) return { phase: "working" };
	if (last.type === "toolCall") {
		if (last.name !== SUBAGENT_TOOL) return { phase: "running-tool", toolName: last.name };
		const settled = toolResults[last.id]?.status;
		if (settled === "done" || settled === "error") return { phase: "working" };
		return last.arguments.run_in_background === true
			? { phase: "running-tool", toolName: last.name }
			: { phase: "waiting-subagents" };
	}
	if (last.type === "text") return last.text.trim() ? { phase: "writing" } : { phase: "working" };
	if (last.type === "thinking")
		return last.thinking.trim() ? { phase: "thinking" } : { phase: "working" };
	return { phase: "working" };
}

export function phaseLabel(t: Translator, { phase, toolName, retry }: StreamStatus): string {
	switch (phase) {
		case "thinking":
			return t("chat.activity.thinkingLive");
		case "writing":
			return t("chat.stream.writing");
		case "running-tool":
			return toolName
				? t("chat.stream.runningTool", { tool: toolName })
				: t("chat.stream.runningAnyTool");
		case "compacting":
			return t("chat.compaction.running");
		case "retrying":
			return retry
				? t(retry.source === "summarization" ? "chat.retry.summarization" : "chat.retry.turn", {
						attempt: retry.attempt,
						max: retry.maxAttempts,
					})
				: t("chat.activity.working");
		case "awaiting":
			return t("chat.stream.awaitingAnswer");
		case "waiting-subagents":
			return t("chat.stream.waitingSubagents");
		default:
			return t("chat.activity.working");
	}
}

const ELAPSED_VISIBLE_MS = 500;

export function nextElapsedTickMs(startedAt: number, now: number): number {
	return 1000 - ((((now - startedAt + 500) % 1000) + 1000) % 1000);
}

export function elapsedText(t: Translator, startedAt: number | null, now: number): string | null {
	if (startedAt === null || now - startedAt < ELAPSED_VISIBLE_MS) return null;
	return formatElapsed(t, now - startedAt);
}

function useElapsedClock(startedAt: number | null): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (startedAt === null) return;
		let timer: ReturnType<typeof setTimeout>;
		const schedule = (from: number) => {
			timer = setTimeout(
				() => {
					const current = Date.now();
					setNow(current);
					schedule(current);
				},
				nextElapsedTickMs(startedAt, from),
			);
		};
		schedule(Date.now());
		return () => clearTimeout(timer);
	}, [startedAt]);
	return now;
}

export function LiveActivity({
	status,
	labelled = true,
	className,
}: {
	status: StreamStatus;
	labelled?: boolean;
	className?: string;
}) {
	const t = useT();
	const startedAt = status.startedAt ?? null;
	const elapsed = elapsedText(t, startedAt, useElapsedClock(startedAt));
	const label = phaseLabel(t, status);
	return (
		<span
			data-testid="stream-indicator"
			data-phase={status.phase}
			role="status"
			aria-live="polite"
			className={cn(
				"flex min-w-0 items-center gap-8 overflow-hidden text-text-muted tr-text-metadata",
				className,
			)}
		>
			<span aria-hidden="true" className="flex shrink-0">
				<RunningIcon className="size-16 text-primary" />
			</span>
			<span className={labelled ? "min-w-0 truncate" : "sr-only"}>{label}</span>
			{elapsed ? (
				<span
					data-testid="stream-elapsed"
					aria-hidden="true"
					className="shrink-0 whitespace-nowrap text-text-subtle tabular-nums"
				>
					{labelled ? `(${elapsed})` : elapsed}
				</span>
			) : null}
		</span>
	);
}

export interface RoundOutcome {
	outcome: "done" | "stopped" | "error";
	elapsedMs: number | null;
	changedFiles: number | null;
}

export function roundOutcomeOf(divider: TurnDividerData | null): RoundOutcome | null {
	if (!divider?.outcome) return null;
	return {
		outcome: divider.outcome,
		elapsedMs: divider.elapsedMs,
		changedFiles: divider.receipt ? divider.changedFiles.length : null,
	};
}

export function RoundOutcomeFlash({ outcome, elapsedMs, changedFiles }: RoundOutcome) {
	const t = useT();
	const status = roundStatus(t, outcome, elapsedMs === null ? null : formatElapsed(t, elapsedMs));
	if (!status) return null;
	const Icon = status.icon;
	return (
		<span
			data-testid="round-outcome-flash"
			data-outcome={outcome}
			role="status"
			className={cn(
				"flex min-w-0 items-center gap-4 overflow-hidden tr-text-metadata",
				outcome === "error" ? "text-feedback-error" : "text-text-default",
			)}
		>
			<Icon
				aria-hidden
				className={cn("size-14 shrink-0", outcome === "done" && "text-feedback-success")}
			/>
			<span className="min-w-0 truncate">
				{changedFiles !== null && changedFiles > 0
					? `${status.text} · ${t("chat.divider.filesChanged", { count: changedFiles })}`
					: status.text}
			</span>
		</span>
	);
}

export function ActivityPreview({
	model,
	level,
	steps,
	context,
}: {
	model: string | null;
	level: ThinkingLevel | null;
	steps: number;
	context: ContextUsage | null;
}) {
	const t = useT();
	const usage = context ? contextPart(context) : null;
	return (
		<span data-testid="activity-preview" className="flex flex-col gap-2">
			{model ? <span>{level ? `${model} · ${t(LEVEL_LABEL[level])}` : model}</span> : null}
			<span className="text-text-muted">{t("chat.divider.toolCalls", { count: steps })}</span>
			{usage ? (
				<span className="text-text-muted tabular-nums">
					{t("chat.activity.previewContext", { usage: `${usage.bar} ${usage.text}` })}
				</span>
			) : null}
		</span>
	);
}
