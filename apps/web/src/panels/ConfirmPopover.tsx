import { RiAlertLine as TriangleAlert } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Popover, PopoverContent } from "@thinkrail/ui/popover";
import { type ReactNode, useId } from "react";

export function ConfirmPopover({
	open,
	onOpenChange,
	title,
	description,
	confirmLabel,
	confirmTestId,
	onConfirm,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: ReactNode;
	confirmLabel?: string;
	confirmTestId?: string;
	onConfirm: () => void;
	children: ReactNode;
}) {
	const t = useT();
	const titleId = useId();
	const descId = useId();
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			{children}
			<PopoverContent
				role="alertdialog"
				aria-labelledby={titleId}
				aria-describedby={description ? descId : undefined}
				align="end"
				className="flex w-320 flex-col gap-8 p-12"
				data-testid="confirm-popover"
			>
				<div className="flex items-center gap-8">
					<TriangleAlert className="size-16 shrink-0 text-feedback-error" />
					<span id={titleId} className="tr-title-compact text-text-default">
						{title}
					</span>
				</div>
				{description ? (
					<p id={descId} className="tr-text-metadata text-text-muted">
						{description}
					</p>
				) : null}
				<div className="flex justify-end gap-8 pt-4">
					<Button variant="outline" size="m" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						size="m"
						data-testid={confirmTestId}
						onClick={() => {
							onConfirm();
							onOpenChange(false);
						}}
					>
						{confirmLabel ?? t("common.confirm")}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
