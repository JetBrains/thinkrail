import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@thinkrail/ui/dialog";

function stopAllDescription(
	t: Translator,
	count: number,
	nested: boolean,
	commands: number,
): string {
	if (!nested && commands === 0) return t("chat.view.stopAllDescription", { count });
	const subagents = t("chat.view.stopAllSubagentCount", { count });
	const run = t("chat.view.stopAllCommandCount", { count: commands });
	if (!nested) return t("chat.view.stopAllWithCommands", { subagents, commands: run });
	return commands > 0
		? t("chat.view.stopAllTreeCommands", { subagents, commands: run })
		: t("chat.view.stopAllTree", { subagents });
}

export function StopAllSubagentsDialog({
	open,
	onOpenChange,
	count,
	nested,
	commands,
	disabled,
	onConfirm,
	onCloseAutoFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	count: number;
	nested: boolean;
	commands: number;
	disabled: boolean;
	onConfirm: () => void;
	onCloseAutoFocus?: (event: Event) => void;
}) {
	const t = useT();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
				<DialogTitle>{t("chat.view.stopAllTitle")}</DialogTitle>
				<DialogDescription>{stopAllDescription(t, count, nested, commands)}</DialogDescription>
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
