import { RiCheckLine as Check, RiFileCopyLine as Copy } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import {
	type KeyboardEventHandler,
	type MouseEventHandler,
	useEffect,
	useRef,
	useState,
} from "react";
import { copyText } from "@/lib";

export function CopyButton({
	getText,
	label,
	className,
	onMouseDown,
	onClick,
	onKeyDown,
}: {
	getText: () => string;
	label?: string;
	className?: string | undefined;
	onMouseDown?: MouseEventHandler<HTMLButtonElement>;
	onClick?: MouseEventHandler<HTMLButtonElement>;
	onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
}) {
	const t = useT();
	const accessibleLabel = label ?? t("chat.copyMessage");
	const [copied, setCopied] = useState(false);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	useEffect(() => () => (timer.current ? clearTimeout(timer.current) : undefined), []);

	return (
		<IconButton
			size="s"
			icon={copied ? Check : Copy}
			data-testid="chat-copy"
			data-hint-reveal
			data-copied={copied || undefined}
			label={accessibleLabel}
			onMouseDown={onMouseDown}
			onKeyDown={onKeyDown}
			onClick={(event) => {
				onClick?.(event);
				void (async () => {
					if (!(await copyText(getText()))) return;
					setCopied(true);
					if (timer.current) clearTimeout(timer.current);
					timer.current = setTimeout(() => setCopied(false), 1200);
				})();
			}}
			className={cn(
				"shrink-0 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 data-[copied]:opacity-100",
				className,
			)}
		/>
	);
}
