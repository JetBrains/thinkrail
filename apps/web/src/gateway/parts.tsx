import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { inputClass } from "@thinkrail/ui/input";
import { type ReactNode, useState } from "react";
import { copyText } from "@/lib";

export const ROW =
	"flex flex-wrap items-center justify-between gap-8 border-border-muted border-b py-8 last:border-b-0";
export function formatTime(t: Translator, at: number): string {
	return new Intl.DateTimeFormat(localeOf(t), { dateStyle: "medium", timeStyle: "short" }).format(
		at,
	);
}

export function Tag({ children }: { children: ReactNode }) {
	return (
		<span className="rounded-sm border border-border-muted px-4 tr-text-metadata text-text-muted">
			{children}
		</span>
	);
}

export function CopyLink({ link }: { link: string }) {
	const t = useT();
	const [copiedLink, setCopiedLink] = useState<string | null>(null);
	const copied = copiedLink === link;
	return (
		<div className="flex items-center gap-8">
			<input
				readOnly
				data-testid="gateway-invite-link"
				value={link}
				aria-label={t("gateway.invites.link")}
				className={inputClass("l", "w-full min-w-0")}
			/>
			<Button
				variant="outline"
				size="l"
				iconLeft={copied ? RiCheckLine : RiFileCopyLine}
				onClick={() => {
					void copyText(link).then((done) => setCopiedLink(done ? link : null));
				}}
			>
				{t(copied ? "common.copied" : "common.copy")}
			</Button>
		</div>
	);
}

/** Asks before an action the admin cannot take back. */
export function ConfirmAction({
	testId,
	title,
	description,
	confirmLabel,
	onCancel,
	onConfirm,
}: {
	testId: string;
	title: string;
	description: string;
	confirmLabel: string;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const t = useT();
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<DialogContent data-testid={`${testId}-dialog`} className="gap-12">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" tabIndex={0} onClick={onCancel}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						tabIndex={0}
						data-testid={`${testId}-confirm`}
						onClick={onConfirm}
					>
						{confirmLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
