import { RiArrowRightLine as ArrowRight, RiScales3Line as Compare } from "@remixicon/react";
import type { SubagentBatchResultDetails } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { InlineButton } from "@thinkrail/ui/button";
import { DiffStatBadge } from "@thinkrail/ui/diff-stat-badge";

export function BatchResultTurn({
	details,
	onOpen,
}: {
	details: SubagentBatchResultDetails;
	onOpen?: (() => void) | undefined;
}) {
	const t = useT();
	const winner = details.members.find((member) => member.label === details.winner);
	return (
		<div data-testid="batch-result" data-role="user" className="flex justify-end">
			<div className="flex w-fit max-w-[85%] min-w-0 flex-wrap items-center gap-4 overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8 tr-text-metadata">
				<span className="shrink-0 text-text-muted">{t("chat.userAgentRun.you")}</span>
				<ArrowRight aria-hidden className="size-12 shrink-0 text-text-muted" />
				<span className="shrink-0 text-text-default">
					{t("chat.batch.result", { label: details.winner, count: details.members.length })}
				</span>
				{winner?.model ? (
					<span className="min-w-0 truncate tr-code-text-small text-text-muted">
						{winner.model}
					</span>
				) : null}
				{winner?.files ? (
					<DiffStatBadge added={winner.added ?? 0} removed={winner.removed ?? 0} />
				) : null}
				{onOpen ? (
					<InlineButton iconLeft={Compare} data-testid="batch-result-open" onClick={onOpen}>
						{t("chat.batch.open")}
					</InlineButton>
				) : null}
			</div>
		</div>
	);
}
