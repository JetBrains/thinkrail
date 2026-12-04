import { type Translator, useT } from "@thinkrail/locales/react";
import { useEffect, useState } from "react";
import { RunningIcon } from "@/components/RunningIcon";
import { formatElapsed } from "./SessionStatsBar";
import type { ChatTurn } from "./types";

export const CHAT_STATUS_SLOT_HEIGHT = 40;

export type StreamPhase = "working" | "thinking" | "running-tool" | "writing" | "compacting";

export interface StreamStatus {
	phase: StreamPhase;
	toolName?: string;
	/** Epoch ms the live round started (its opener's timestamp — the send time). */
	startedAt?: number;
}

export function streamStatus(turns: ChatTurn[], currentAssistantId: string | null): StreamStatus {
	const lastTurn = turns.at(-1);
	if (lastTurn?.kind === "compaction" && lastTurn.status === "running")
		return { phase: "compacting" };
	const active =
		turns.find(
			(t): t is Extract<ChatTurn, { kind: "assistant" }> =>
				t.kind === "assistant" && t.id === currentAssistantId,
		) ?? (currentAssistantId == null && lastTurn?.kind === "assistant" ? lastTurn : undefined);
	const last = active?.message.content.at(-1);
	if (!last) return { phase: "working" };
	if (last.type === "toolCall") return { phase: "running-tool", toolName: last.name };
	if (last.type === "text") return last.text.trim() ? { phase: "writing" } : { phase: "working" };
	if (last.type === "thinking")
		return last.thinking.trim() ? { phase: "thinking" } : { phase: "working" };
	return { phase: "working" };
}

export function phaseLabel(t: Translator, { phase, toolName }: StreamStatus): string {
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
		default:
			return t("chat.activity.working");
	}
}

function useNowTicking(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, [active]);
	return now;
}

export function StreamIndicator({ status }: { status: StreamStatus }) {
	const t = useT();
	const startedAt = status.startedAt ?? null;
	const now = useNowTicking(startedAt !== null);
	const elapsed = startedAt === null ? null : formatElapsed(t, Math.max(0, now - startedAt));
	return (
		<div
			data-testid="stream-indicator"
			data-phase={status.phase}
			role="status"
			aria-live="polite"
			className="flex min-w-0 items-center gap-8 overflow-hidden py-4 text-text-muted tr-text-metadata"
		>
			<span aria-hidden="true" className="flex shrink-0">
				<RunningIcon className="size-16 text-primary" />
			</span>
			<span className="min-w-0 truncate">{phaseLabel(t, status)}</span>
			{elapsed ? (
				<span
					data-testid="stream-elapsed"
					aria-hidden="true"
					className="flex shrink-0 items-center gap-8 whitespace-nowrap"
				>
					<span>·</span>
					<span>{t("chat.stream.elapsed", { time: elapsed })}</span>
				</span>
			) : null}
		</div>
	);
}

export function StreamStatusSlot({
	status,
	measureClassName = "mx-auto max-w-3xl",
}: {
	status: StreamStatus | null;
	measureClassName?: string;
}) {
	return (
		<div
			data-testid="chat-status-slot"
			data-active={status !== null}
			aria-hidden={status === null ? true : undefined}
			className={`${measureClassName} h-40 overflow-hidden px-chat-gutter`}
		>
			{status ? <StreamIndicator status={status} /> : null}
		</div>
	);
}
