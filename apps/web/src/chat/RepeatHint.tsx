import {
	RiCloseLine as Close,
	RiInformationLine as Info,
	RiCheckboxCircleLine as Saved,
} from "@remixicon/react";
import type { RepeatMatch, RepeatPick } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { localeOf, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";

const ORDER: readonly RepeatPick[] = ["skill", "template", "rule"];

const ACTION_LABEL: Record<RepeatPick, MessageKey> = {
	skill: "chat.repeatHint.skill",
	template: "chat.repeatHint.template",
	rule: "chat.repeatHint.rule",
};

const PITCH: Record<RepeatPick, MessageKey> = {
	skill: "chat.repeatHint.pitchSkill",
	template: "chat.repeatHint.pitchTemplate",
	rule: "chat.repeatHint.pitchRule",
};

export function repeatActions(pick: RepeatPick, template = true): RepeatPick[] {
	return [pick, ...ORDER.filter((kind) => kind !== pick)].filter(
		(kind) => template || kind !== "template",
	);
}

export type RepeatHintView =
	| { kind: "match"; match: RepeatMatch; sent: boolean }
	| { kind: "saved"; message: string };

export function RepeatHint({
	view,
	onSave,
	onNever,
	onDismiss,
	className,
}: {
	view: RepeatHintView;
	onSave: (kind: RepeatPick) => void;
	onNever: () => void;
	onDismiss: () => void;
	className?: string | undefined;
}) {
	const t = useT();
	if (view.kind === "saved") {
		return (
			<div
				role="status"
				data-testid="repeat-hint-saved"
				className={cn(
					"flex items-center gap-8 rounded-sm border border-feedback-success-muted bg-feedback-success-subtle px-12 py-8 tr-text-ui text-text-default",
					className,
				)}
			>
				<Saved className="size-14 shrink-0 text-feedback-success" aria-hidden />
				<p className="min-w-0 flex-1">{view.message}</p>
				<IconButton
					variant="ghost"
					size="s"
					icon={Close}
					label={t("common.dismiss")}
					data-testid="repeat-hint-dismiss"
					onClick={onDismiss}
				/>
			</div>
		);
	}
	const { match, sent } = view;
	const date = new Intl.DateTimeFormat(localeOf(t), { day: "numeric", month: "short" }).format(
		new Date(match.since),
	);
	return (
		<div
			role="note"
			data-testid="repeat-hint"
			data-pick={match.pick}
			data-sent={sent}
			className={cn(
				"flex items-start gap-8 rounded-sm border border-feedback-info-muted bg-feedback-info-subtle px-12 py-8 text-left",
				className,
			)}
		>
			<Info className="mt-2 size-14 shrink-0 text-feedback-info" aria-hidden />
			<div className="flex min-w-0 flex-1 flex-col gap-6 tr-text-ui text-text-default">
				<p>
					<strong className="tr-text-emphasis">
						{t(sent ? "chat.repeatHint.sent" : "chat.repeatHint.drafting", {
							count: match.sessions,
							date,
						})}
					</strong>{" "}
					<span className="text-text-muted">{t(PITCH[match.pick])}</span>
				</p>
				<div className="flex flex-wrap items-center gap-8">
					{repeatActions(match.pick, match.drafts.templateBody !== null).map((kind, index) => (
						<Button
							key={kind}
							variant={index === 0 ? "primary" : "outline"}
							size="m"
							data-testid={`repeat-hint-${kind}`}
							onClick={() => onSave(kind)}
						>
							{t(ACTION_LABEL[kind])}
						</Button>
					))}
					<Button variant="ghost" size="m" data-testid="repeat-hint-never" onClick={onNever}>
						{t("chat.repeatHint.never")}
					</Button>
				</div>
			</div>
			<IconButton
				variant="ghost"
				size="s"
				icon={Close}
				label={t("common.dismiss")}
				data-testid="repeat-hint-dismiss"
				onClick={onDismiss}
			/>
		</div>
	);
}
