import { useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";

export function RunningIcon({ className }: { className?: string | undefined }) {
	const t = useT();
	return (
		<span
			data-testid="running-icon"
			data-running="true"
			role="img"
			aria-label={t("components.runningIcon.label")}
			className={cn("inline-block shrink-0 overflow-hidden", className)}
		>
			<span
				aria-hidden="true"
				data-testid="running-icon-frames"
				className="block w-full running-icon-strip"
			/>
		</span>
	);
}
