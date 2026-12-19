import {
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiArrowRightUpLine,
	RiTeamLine,
} from "@remixicon/react";
import type { PeerOutcome, PeerReportDetails, PeerTaskDetails } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, InlineButton } from "@thinkrail/ui/button";
import { useChatActions } from "./ChatActions";
import { useFold } from "./foldState";
import { Markdown } from "./Markdown";

const CARD =
	"max-w-[85%] overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8";

export function PeerTaskCard({ details }: { details: PeerTaskDetails }) {
	const t = useT();
	const actions = useChatActions();
	return (
		<div data-testid="peer-task-card" className={CARD}>
			<span className="flex items-center gap-4 tr-text-reading text-text-default">
				<RiTeamLine className="size-14 shrink-0 text-text-muted" aria-hidden />
				{details.spawnerTitle
					? t("chat.peer.taskFrom", { parent: details.spawnerTitle })
					: t("chat.peer.taskFromParent")}
			</span>
			<div className="mt-4 tr-text-reading text-text-default [&>div>*:last-child]:mb-0">
				<Markdown text={details.task} />
			</div>
			{actions?.openChat ? (
				<Button
					type="button"
					variant="outline"
					size="m"
					data-testid="peer-task-open-parent"
					className="mt-8"
					onClick={() => actions.openChat?.(details.spawnerSessionId)}
				>
					{t("chat.peer.openParent")}
				</Button>
			) : null}
		</div>
	);
}

function outcomeWord(t: Translator, outcome: PeerOutcome): string {
	switch (outcome) {
		case "completed":
			return t("chat.peer.outcome.completed");
		case "failed":
			return t("chat.peer.outcome.failed");
		case "length":
			return t("chat.peer.outcome.length");
		case "interrupted":
			return t("chat.peer.outcome.interrupted");
		case "stopped":
			return t("chat.peer.outcome.stopped");
		case "needs-user":
			return t("chat.peer.outcome.needsUser");
	}
}

const REPORT_HEADER = /^Peer chat "[^\n]*" \([^\n]*\) [^\n]*:(?:\n\n|$)/;
const REPORT_HINT =
	/\n*(?:Send it more work with Agent\(\{ resume: "[^"\n]*", task \}\)\.|The user answers it in that chat; you need not act\.)$/;

export function peerReportBody(text: string): string {
	return text.replace(REPORT_HEADER, "").replace(REPORT_HINT, "").trim();
}

export function PeerReportRow({
	id,
	details,
	text,
}: {
	id: string;
	details: PeerReportDetails;
	text: string;
}) {
	const t = useT();
	const actions = useChatActions();
	const body = peerReportBody(text);
	const [expanded, toggle, toggleRef] = useFold(`${id}:peer-report`, false);
	const Chevron = expanded ? RiArrowDownSLine : RiArrowRightSLine;
	return (
		<div
			data-testid="peer-report"
			data-chat-fold-root
			data-outcome={details.outcome}
			data-expanded={expanded}
			className="flex flex-col gap-4"
		>
			<div className="flex min-w-0 items-center gap-4 text-text-muted tr-text-metadata">
				{body ? (
					<button
						ref={toggleRef}
						type="button"
						data-chat-item-toggle
						aria-expanded={expanded}
						aria-label={t("chat.peer.reportToggle", { title: details.title })}
						onClick={toggle}
						className="flex shrink-0 items-center rounded-sm hover:text-text-default focus-visible:focus-ring"
					>
						<Chevron className="size-16" aria-hidden />
					</button>
				) : null}
				<RiTeamLine className="size-14 shrink-0" aria-hidden />
				<span className="shrink-0">{t("chat.peer.reportLabel")}</span>
				<span className="shrink-0 text-text-default">{details.roleName}</span>
				<span className="min-w-0 truncate">{details.title}</span>
				<span
					className={
						details.outcome === "needs-user" || details.outcome === "failed"
							? "shrink-0 text-feedback-warning"
							: "shrink-0"
					}
				>
					{outcomeWord(t, details.outcome)}
				</span>
				{actions?.openChat ? (
					<InlineButton
						iconLeft={RiArrowRightUpLine}
						data-testid="peer-report-open"
						onClick={() => actions.openChat?.(details.peerSessionId)}
						className="shrink-0"
					>
						{t("chat.peer.openChat")}
					</InlineButton>
				) : null}
			</div>
			{expanded && body ? (
				<div className="pl-24 tr-text-reading text-text-default">
					<Markdown text={body} />
				</div>
			) : null}
		</div>
	);
}
