import { RiCloseLine as Close, RiAlertLine as TriangleAlert } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";

export function SendUnconfirmedNotice({
	onDismiss,
	className,
}: {
	onDismiss: () => void;
	className?: string;
}) {
	const t = useT();
	return (
		<div
			role="alert"
			data-testid="send-unconfirmed"
			className={cn(
				"flex items-start gap-8 rounded-sm border border-feedback-warning-muted bg-feedback-warning-subtle px-12 py-8",
				className,
			)}
		>
			<TriangleAlert className="mt-2 size-14 shrink-0 text-feedback-warning" aria-hidden />
			<p className="min-w-0 flex-1 tr-text-ui text-text-default">
				{t("chat.view.sendUnconfirmed")}
			</p>
			<IconButton
				variant="ghost"
				size="s"
				icon={Close}
				label={t("common.dismiss")}
				data-testid="send-unconfirmed-dismiss"
				onClick={onDismiss}
				className="shrink-0"
			/>
		</div>
	);
}
