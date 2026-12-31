import { RiBookOpenLine as BookOpen } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";

export function SkillsButton({
	onOpen,
	testId,
	className,
}: {
	onOpen: () => void;
	testId: string;
	className?: string;
}) {
	const t = useT();
	return (
		<IconTooltip label={t("chat.skills.title")}>
			<Button
				variant="ghost"
				size="s"
				iconLeft={BookOpen}
				data-testid={testId}
				onClick={onOpen}
				className={cn("shrink-0", className)}
			>
				{t("chat.skills.title")}
			</Button>
		</IconTooltip>
	);
}
