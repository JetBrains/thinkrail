import { RiArrowDownSLine, RiArrowRightUpLine, RiCheckLine, RiTeamLine } from "@remixicon/react";
import { PEER_NOTIFY_POLICIES, type PeerNotify } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";

export function peerNotifyLabel(t: Translator, notify: PeerNotify): string {
	switch (notify) {
		case "auto":
			return t("chat.peer.notify.auto");
		case "stuck":
			return t("chat.peer.notify.stuck");
		case "off":
			return t("chat.peer.notify.off");
	}
}

function notifyHint(t: Translator, notify: PeerNotify): string {
	switch (notify) {
		case "auto":
			return t("chat.peer.notify.autoHint");
		case "stuck":
			return t("chat.peer.notify.stuckHint");
		case "off":
			return t("chat.peer.notify.offHint");
	}
}

export function PeerLineageChip({
	parentTitle,
	notify,
	orphaned,
	pending,
	onNotify,
	onOpenParent,
}: {
	parentTitle: string;
	notify: PeerNotify;
	orphaned: boolean;
	pending: boolean;
	onNotify: (notify: PeerNotify) => void;
	onOpenParent: () => void;
}) {
	const t = useT();
	const lineage = orphaned ? t("chat.peer.ofDeleted") : t("chat.peer.of", { parent: parentTitle });
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				data-testid="peer-lineage"
				data-notify={notify}
				data-orphaned={orphaned || undefined}
				aria-label={t("chat.peer.chipLabel", { lineage, notify: peerNotifyLabel(t, notify) })}
				className="flex min-w-0 max-w-320 items-center gap-4 rounded-sm px-4 text-text-muted tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring data-[state=open]:bg-control-bg-selected data-[state=open]:text-text-default"
			>
				<RiTeamLine className="size-14 shrink-0" aria-hidden />
				<span className="min-w-0 truncate">{lineage}</span>
				<span aria-hidden>·</span>
				<span className="shrink-0 whitespace-nowrap">
					{t("chat.peer.reports", { notify: peerNotifyLabel(t, notify) })}
				</span>
				<RiArrowDownSLine className="size-14 shrink-0" aria-hidden />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" data-testid="peer-lineage-menu" className="w-320">
				<DropdownMenuLabel>{t("chat.peer.reportsTitle")}</DropdownMenuLabel>
				<DropdownMenuRadioGroup
					value={notify}
					onValueChange={(value) => {
						const next = PEER_NOTIFY_POLICIES.find((policy) => policy === value);
						if (next && next !== notify) onNotify(next);
					}}
				>
					{PEER_NOTIFY_POLICIES.map((policy) => (
						<DropdownMenuRadioItem
							key={policy}
							value={policy}
							data-testid={`peer-notify-${policy}`}
							disabled={orphaned || pending}
							className="justify-between"
						>
							<span className="flex min-w-0 flex-col">
								<span>{peerNotifyLabel(t, policy)}</span>
								<span className="text-text-muted tr-text-metadata">{notifyHint(t, policy)}</span>
							</span>
							{notify === policy ? (
								<RiCheckLine className="size-14 shrink-0 text-primary" aria-hidden />
							) : null}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					data-testid="peer-open-parent"
					disabled={orphaned}
					onSelect={onOpenParent}
				>
					<RiArrowRightUpLine className="size-14 shrink-0" aria-hidden />
					<span className="min-w-0 flex-1 truncate">{t("chat.peer.openParent")}</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
