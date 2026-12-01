import { useT } from "@thinkrail/locales/react";

export function RunningDot() {
	const t = useT();
	return (
		<span
			data-testid="running-dot"
			role="img"
			aria-label={t("components.runningIcon.label")}
			className="flex size-20 shrink-0 items-center justify-center"
		>
			<span aria-hidden className="size-6 rounded-full bg-feedback-success" />
		</span>
	);
}
