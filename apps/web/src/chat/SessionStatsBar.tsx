import type { ContextUsage, SessionStats } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";

export function formatTokens(count: number): string {
	if (count < 1_000) return count.toString();
	if (count < 9_950) return `${(count / 1_000).toFixed(1)}k`;
	if (count < 999_500) return `${Math.round(count / 1_000)}k`;
	if (count < 9_950_000) return `${(count / 1_000_000).toFixed(1)}M`;
	if (count < 999_500_000) return `${Math.round(count / 1_000_000)}M`;
	if (count < 9_950_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
	return `${Math.round(count / 1_000_000_000)}B`;
}

export function formatCost(cost: number): string {
	return `$${cost.toFixed(3)}`;
}

export function formatElapsed(t: Translator, ms: number): string {
	const totalSec = Math.round(ms / 1000);
	const minutes = Math.floor(totalSec / 60);
	const seconds = totalSec % 60;
	return minutes > 0
		? t("chat.elapsed.minutesSeconds", { minutes, seconds })
		: t("chat.elapsed.seconds", { seconds });
}

export function usageParts(stats: SessionStats): string[] {
	const parts: string[] = [];
	if (stats.tokens.input) parts.push(`↑${formatTokens(stats.tokens.input)}`);
	if (stats.tokens.output) parts.push(`↓${formatTokens(stats.tokens.output)}`);
	if (stats.tokens.cacheRead) parts.push(`R${formatTokens(stats.tokens.cacheRead)}`);
	if (stats.tokens.cacheWrite) parts.push(`W${formatTokens(stats.tokens.cacheWrite)}`);
	if (stats.cost) parts.push(formatCost(stats.cost));
	return parts;
}

export function contextPart(usage: ContextUsage): { bar: string; text: string } {
	const filled =
		usage.percent === null ? 0 : Math.round(Math.min(100, Math.max(0, usage.percent)) / 20);
	const contextWindow = formatTokens(usage.contextWindow);
	return {
		bar: `${"▰".repeat(filled)}${"▱".repeat(5 - filled)}`,
		text:
			usage.percent === null
				? `?/${contextWindow}`
				: `${usage.percent.toFixed(1)}%/${contextWindow}`,
	};
}

export function SessionStatsBar({
	stats,
	onOpenContext,
}: {
	stats: SessionStats | null;
	onOpenContext?: (() => void) | undefined;
}) {
	const t = useT();
	if (!stats) return null;
	const parts = usageParts(stats);
	const context = stats.contextUsage ? contextPart(stats.contextUsage) : null;
	if (parts.length === 0 && !context) return null;

	return (
		<div
			data-testid="session-stats"
			className="flex min-w-0 flex-nowrap items-center justify-end gap-x-4 overflow-hidden text-text-muted tr-text-metadata"
			title={t("chat.stats.usageLegend")}
		>
			{parts.map((part, index) => (
				<span key={part} className="flex items-center gap-4 whitespace-nowrap">
					{index > 0 ? <span aria-hidden="true">·</span> : null}
					{part}
				</span>
			))}
			{context ? (
				<span className="flex items-center gap-4 whitespace-nowrap">
					{parts.length > 0 ? <span aria-hidden="true">·</span> : null}
					{onOpenContext ? (
						<button
							type="button"
							data-testid="session-stats-context"
							title={t("chat.stats.openContext")}
							onClick={onOpenContext}
							className="flex items-center gap-4 rounded-sm hover:text-text-default focus-visible:focus-ring"
						>
							<span aria-hidden="true" className="text-primary">
								{context.bar}
							</span>
							{context.text}
						</button>
					) : (
						<span className="flex items-center gap-4" title={t("chat.stats.contextUsed")}>
							<span aria-hidden="true" className="text-primary">
								{context.bar}
							</span>
							{context.text}
						</span>
					)}
				</span>
			) : null}
		</div>
	);
}
