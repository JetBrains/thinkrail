import {
	RiArrowRightLine as ArrowRight,
	RiScales3Line as Compare,
	RiGitMergeLine as Integration,
} from "@remixicon/react";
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
	if (details.kind === "parallel") return <ParallelResult details={details} onOpen={onOpen} />;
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

function ParallelResult({
	details,
	onOpen,
}: {
	details: SubagentBatchResultDetails;
	onOpen?: (() => void) | undefined;
}) {
	const t = useT();
	const applied = details.applied ?? [];
	const failed = (details.integration ?? []).filter((check) => check.state !== "passed").length;
	const by =
		details.appliedBy === "agent" ? t("chat.parallel.result.agent") : t("chat.userAgentRun.you");
	return (
		<div
			data-testid="batch-result"
			data-kind="parallel"
			data-role="user"
			className="flex justify-end"
		>
			<div className="flex w-fit max-w-[85%] min-w-0 flex-wrap items-center gap-4 overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8 tr-text-metadata">
				{applied.length > 0 ? (
					<>
						<span className="shrink-0 text-text-muted">{by}</span>
						<ArrowRight aria-hidden className="size-12 shrink-0 text-text-muted" />
						<span className="shrink-0 text-text-default">
							{t("chat.parallel.result.applied", {
								count: applied.length,
								labels: applied.join(", "),
							})}
						</span>
						{details.integration?.length ? (
							<span className={failed > 0 ? "text-feedback-warning" : "text-text-muted"}>
								{failed > 0
									? t("chat.parallel.result.checksFailed", { count: failed })
									: t("chat.parallel.result.checksPassed")}
							</span>
						) : null}
					</>
				) : (
					<span className="shrink-0 text-text-default">
						{t("chat.parallel.result.ready", { count: details.members.length })}
					</span>
				)}
				{onOpen ? (
					<InlineButton iconLeft={Integration} data-testid="batch-result-open" onClick={onOpen}>
						{t("chat.parallel.open")}
					</InlineButton>
				) : null}
			</div>
		</div>
	);
}
