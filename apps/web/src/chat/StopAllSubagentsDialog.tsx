import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@thinkrail/ui/dialog";

export function StopAllSubagentsDialog({
	open,
	onOpenChange,
	count,
	disabled,
	onConfirm,
	onCloseAutoFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	count: number;
	disabled: boolean;
	onConfirm: () => void;
	onCloseAutoFocus?: (event: Event) => void;
}) {
	const t = useT();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
				<DialogTitle>{t("chat.view.stopAllTitle")}</DialogTitle>
				<DialogDescription>{t("chat.view.stopAllDescription", { count })}</DialogDescription>
				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						data-testid="resources-stop-all-confirm"
						disabled={disabled}
						onClick={() => {
							onConfirm();
							onOpenChange(false);
						}}
					>
						{t("chat.view.stopAllConfirm", { count })}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
