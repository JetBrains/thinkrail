import {
	RiPencilLine as Pencil,
	RiCornerDownLeftLine as Queued,
	RiCloseLine as X,
} from "@remixicon/react";
import type { QueueLane, SessionQueueState } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";

export function queueSize(queue: SessionQueueState): number {
	return queue.steering.length + queue.followUp.length;
}

export function QueueCard({
	queue,
	held = false,
	onEdit,
	onRemove,
}: {
	queue: SessionQueueState;
	held?: boolean;
	onEdit?: ((kind: QueueLane, index: number) => void) | undefined;
	onRemove?: ((kind: QueueLane, index: number) => void) | undefined;
}) {
	const t = useT();
	const items = [
		...queue.steering.map((text, index) => ({
			kind: "steering" as const,
			index,
			label: t("chat.queue.steering"),
			hint: t("chat.queue.steeringHint"),
			text,
		})),
		...queue.followUp.map((text, index) => ({
			kind: "followUp" as const,
			index,
			label: t("chat.queue.followUp"),
			hint: t("chat.queue.followUpHint"),
			text,
		})),
	];
	if (items.length === 0) return null;
	return (
		<div
			data-testid="queue-card"
			data-held={held || undefined}
			className="flex min-w-0 flex-col gap-2 text-text-muted tr-text-metadata"
		>
			<div className="flex min-h-panel-row items-center gap-8 px-8">
				<Queued className="size-14 shrink-0" />
				<span className="text-text-default">{t("chat.queue.title")}</span>
				<span>{t("chat.queue.count", { count: items.length })}</span>
			</div>
			{items.map((item) => (
				<div
					key={`${item.kind}:${item.index}`}
					data-testid="queue-item"
					data-kind={item.kind}
					data-index={item.index}
					title={`${item.text} — ${item.hint}`}
					className="flex w-full items-center gap-8 px-8"
				>
					<span className="min-w-0 flex-1 truncate">
						<span className="text-text-default">{item.label}:</span> {item.text}
					</span>
					{onEdit ? (
						<IconButton
							icon={Pencil}
							size="s"
							data-testid="queue-item-edit"
							label={t("chat.queue.edit", { text: item.text })}
							tooltip={t("common.edit")}
							disabled={held}
							onClick={() => onEdit(item.kind, item.index)}
							className="shrink-0"
						/>
					) : null}
					{onRemove ? (
						<IconButton
							icon={X}
							size="s"
							data-testid="queue-item-remove"
							label={t("chat.queue.remove", { text: item.text })}
							tooltip={t("common.remove")}
							disabled={held}
							onClick={() => onRemove(item.kind, item.index)}
							className="shrink-0"
						/>
					) : null}
				</div>
			))}
		</div>
	);
}
