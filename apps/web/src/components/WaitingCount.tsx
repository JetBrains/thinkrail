import { localeOf, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";

export function WaitingCount({
	count,
	testId,
	className,
}: {
	count: number;
	testId: string;
	className?: string | undefined;
}) {
	const t = useT();
	return (
		<span
			data-testid={testId}
			data-count={count}
			className={cn(
				"inline-flex min-w-16 shrink-0 items-center justify-center rounded-full bg-primary px-2 tr-text-label-pill text-text-on-primary",
				className,
			)}
		>
			{new Intl.NumberFormat(localeOf(t)).format(count)}
		</span>
	);
}
