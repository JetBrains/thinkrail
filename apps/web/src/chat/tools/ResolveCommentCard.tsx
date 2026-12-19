import {
	RiCheckboxCircleLine as CheckCircle2,
	RiCloseCircleLine as Dismissed,
	RiQuestionLine as Escalated,
} from "@remixicon/react";
import { strArg, type ToolRenderProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import type { ReactNode } from "react";

export function ResolveCommentCard({ args, status }: ToolRenderProps): ReactNode {
	const t = useT();
	const commentId = strArg(args, "commentId");
	const note = strArg(args, "note");
	const outcome = strArg(args, "outcome");
	const failed = status === "error";
	const Icon =
		outcome === "dismissed" ? Dismissed : outcome === "escalated" ? Escalated : CheckCircle2;
	return (
		<div className="flex items-start gap-4 tr-text-ui" data-outcome={outcome || "resolved"}>
			<Icon
				className={cn(
					"mt-2 size-12 shrink-0",
					failed
						? "text-feedback-error"
						: outcome === "escalated"
							? "text-feedback-warning"
							: outcome === "dismissed"
								? "text-text-muted"
								: "text-feedback-success",
				)}
			/>
			<div className="min-w-0">
				<span className="tr-code-text text-text-muted">{commentId}</span>
				{failed ? (
					<span className="ml-4 text-feedback-error">{t("tools.resolveComment.failed")}</span>
				) : (
					<span className="ml-4 text-text-muted">
						{outcome === "dismissed"
							? t("tools.resolveComment.dismissed")
							: outcome === "escalated"
								? t("tools.resolveComment.escalated")
								: t("tools.resolveComment.resolved")}
					</span>
				)}
				{note && <p className="text-text-subtle italic">{note}</p>}
			</div>
		</div>
	);
}
