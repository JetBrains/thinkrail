import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import type { ActionBadge } from "../lib";

/** The count as a footnote, hidden from assistive technology: its owner says it through `badgedName`. */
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
			data-count={badge.count}
			className={cn("shrink-0 tr-text-caption text-text-subtle tabular-nums", className)}
		>
			{new Intl.NumberFormat(localeOf(t)).format(badge.count)}
		</span>
	);
}

/** An action's name with what its badge counts, "Insights · 3 findings to look at". */
export function badgedName(t: Translator, name: string, badge: ActionBadge | undefined): string {
	return badge ? t("components.countBadge.named", { name, badge: badge.label }) : name;
}
