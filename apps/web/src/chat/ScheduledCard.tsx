import {
	RiTimeLine as Clock,
	RiPencilLine as Pencil,
	RiSendPlane2Line as SendNow,
	RiCloseLine as X,
} from "@remixicon/react";
import type { ScheduledSend } from "@thinkrail/contracts";
import { localeOf, useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { useNow } from "@/components/useNow";
import { formatSendAt, formatUntil } from "./scheduleTimes";

export interface ScheduledCardProps {
	scheduled: readonly ScheduledSend[];
	/** Pins the clock (tests); the card otherwise ticks with `useNow`. */
	now?: number;
	onSendNow: (id: string) => void;
	onEdit: (id: string) => void;
	onRemove: (id: string) => void;
}

function useWhen() {
	const t = useT();
	const locale = localeOf(t);
	return (send: ScheduledSend, now: number): { label: string; warning: boolean } => {
		const at = formatSendAt(send.sendAt, now, locale);
		if (send.sending) return { label: t("chat.scheduled.sending"), warning: false };
		if (send.editing) return { label: t("chat.scheduled.editing"), warning: true };
		if (send.failure === "missed")
			return { label: t("chat.scheduled.missed", { at }), warning: true };
		if (send.failure === "failed")
			return { label: t("chat.scheduled.failed", { at }), warning: true };
		return {
			label: t("chat.scheduled.when", { at, until: formatUntil(send.sendAt, now, locale) }),
			warning: false,
		};
	};
}

export function ScheduledCard({
	scheduled,
	now: pinnedNow,
	onSendNow,
	onEdit,
	onRemove,
}: ScheduledCardProps) {
	const t = useT();
	const when = useWhen();
	const ticking = useNow();
	const now = pinnedNow ?? ticking;
	if (scheduled.length === 0) return null;
	return (
		<div
			data-testid="scheduled-card"
			data-focus-list="scheduled-sends"
			className="flex min-w-0 flex-col gap-2 text-text-muted tr-text-metadata"
		>
			<div className="flex min-h-28 items-center gap-8 px-8">
				<Clock className="size-14 shrink-0" />
				<span className="text-text-default">{t("chat.scheduled.title")}</span>
				<span>{t("chat.queue.count", { count: scheduled.length })}</span>
			</div>
			{scheduled.map((send) => {
				const status = when(send, now);
				const text =
					send.text.trim() || t("chat.scheduled.imagesOnly", { count: send.imageCount ?? 0 });
				const busy = send.sending === true;
				return (
					<div
						key={send.id}
						data-testid="scheduled-item"
						data-focus-row={send.id}
						// Holds focus while a send on its way disables every control of the row.
						tabIndex={-1}
						data-failure={send.failure}
						data-sending={busy || undefined}
						title={text}
						className="flex w-full items-center gap-8 rounded-sm px-8 focus-visible:focus-ring"
					>
						<span className="flex min-w-0 flex-1 flex-col">
							<span
								data-testid="scheduled-item-when"
								className={cn("truncate", status.warning && "text-feedback-warning")}
							>
								{status.label}
							</span>
							<span className="truncate text-text-default">{text}</span>
						</span>
						<IconButton
							icon={SendNow}
							size="s"
							data-testid="scheduled-item-send-now"
							label={t("chat.scheduled.sendNow", { text })}
							tooltip={t("chat.scheduled.sendNowTooltip")}
							disabled={busy}
							onClick={() => onSendNow(send.id)}
							className="shrink-0"
						/>
						<IconButton
							icon={Pencil}
							size="s"
							data-testid="scheduled-item-edit"
							data-focus-row-primary
							label={t("chat.scheduled.edit", { text })}
							tooltip={t("common.edit")}
							disabled={busy}
							onClick={() => onEdit(send.id)}
							className="shrink-0"
						/>
						<IconButton
							icon={X}
							size="s"
							data-testid="scheduled-item-remove"
							label={t("chat.scheduled.remove", { text })}
							tooltip={t("common.remove")}
							disabled={busy}
							onClick={() => onRemove(send.id)}
							className="shrink-0"
						/>
					</div>
				);
			})}
		</div>
	);
}
