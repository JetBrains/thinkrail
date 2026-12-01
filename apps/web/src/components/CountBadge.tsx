import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import type { ActionBadge, ActionBadgeTone } from "../lib";

const TONE = {
	error: "border-feedback-error-muted bg-feedback-error-subtle text-feedback-error",
	warning: "border-feedback-warning-muted bg-feedback-warning-subtle text-feedback-warning",
	info: "border-feedback-info-muted bg-feedback-info-subtle text-feedback-info",
} as const satisfies Record<ActionBadgeTone, string>;

/** The count alone, hidden from assistive technology: its owner says it through `badgedName`. */
export function CountBadge({
	badge,
	testId,
	className,
}: {
	badge: ActionBadge;
	testId: string;
	className?: string | undefined;
}) {
	const t = useT();
	return (
		<span
			aria-hidden="true"
			data-testid={testId}
			data-tone={badge.tone}
			data-count={badge.count}
			className={cn(
				"inline-flex h-16 min-w-16 shrink-0 items-center justify-center rounded-full border px-4 tr-text-caption tabular-nums",
				TONE[badge.tone],
				className,
			)}
		>
			{new Intl.NumberFormat(localeOf(t)).format(badge.count)}
		</span>
	);
}

/** An action's name with what its badge counts, "Insights · 3 findings to look at". */
export function badgedName(t: Translator, name: string, badge: ActionBadge | undefined): string {
	return badge ? t("components.countBadge.named", { name, badge: badge.label }) : name;
}
