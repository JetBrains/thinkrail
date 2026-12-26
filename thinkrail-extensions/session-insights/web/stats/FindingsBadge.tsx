import type { MessageKey } from "@thinkrail/extension-sdk/i18n";
import { localeOf, type Translator, useT } from "@thinkrail/extension-sdk/i18n";
import { IconTooltip } from "@thinkrail/extension-sdk/ui/tooltip";
import type { FindingSeverity } from "@thinkrail/pi-session-insights/core";
import { Fragment } from "react";
import { formatCount } from "../format";
import type { FindingsTally } from "./useFindings";

const SEVERITIES: readonly FindingSeverity[] = ["error", "warning", "info"];

const SEVERITY_COUNT = {
	error: "sessionInsights.insights.badgeErrors",
	warning: "sessionInsights.insights.badgeWarnings",
	info: "sessionInsights.insights.badgeInfo",
} as const satisfies Record<FindingSeverity, MessageKey>;

type SeverityCounts = Readonly<Record<FindingSeverity, number>>;

function severityParts(
	t: Translator,
	tally: SeverityCounts,
): { severity: FindingSeverity; text: string }[] {
	return SEVERITIES.filter((severity) => tally[severity] > 0).map((severity) => ({
		severity,
		text: t(SEVERITY_COUNT[severity], { count: tally[severity] }),
	}));
}

/** "7 findings · 2 warnings, 5 info": the findings not hidden and how severe they are. */
export function findingsSummary(t: Translator, tally: FindingsTally): string {
	return t("sessionInsights.insights.badgeTitle", {
		findings: t("sessionInsights.insights.badge", { count: tally.total }),
		severities: severityParts(t, tally)
			.map((part) => part.text)
			.join(", "),
	});
}

/** "1 error · 2 warnings · 1 info": the visible findings by severity as quiet text; nothing at zero. */
export function SeverityTally({ tally, testId }: { tally: SeverityCounts; testId: string }) {
	const t = useT();
	const parts = severityParts(t, tally);
	if (parts.length === 0) return null;
	return (
		<span data-testid={testId} className="tr-text-metadata text-text-muted tabular-nums">
			{parts.map((part, at) => (
				<Fragment key={part.severity}>
					{at > 0 ? " · " : null}
					<span data-testid={`${testId}-${part.severity}`}>{part.text}</span>
				</Fragment>
			))}
		</span>
	);
}

/** The count of findings not hidden as a footnote after its owner's name; nothing at zero. */
export function FindingsBadge({
	tally,
	testId,
	tooltip = false,
}: {
	tally: FindingsTally;
	testId: string;
	tooltip?: boolean;
}) {
	const t = useT();
	if (tally.total === 0) return null;
	const summary = findingsSummary(t, tally);
	const badge = (
		<span
			data-testid={testId}
			className="shrink-0 -translate-y-2 pl-2 tr-text-caption text-text-subtle tabular-nums"
		>
			<span aria-hidden="true">{formatCount(localeOf(t), tally.total)}</span>
			<span className="sr-only">{summary}</span>
		</span>
	);
	return tooltip ? <IconTooltip label={summary}>{badge}</IconTooltip> : badge;
}
