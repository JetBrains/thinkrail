import { RiArrowLeftSLine as Back, RiTimeLine as Clock } from "@remixicon/react";
import { SCHEDULED_SEND_MAX_AHEAD_MS } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { localeOf, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { inputClass } from "@thinkrail/ui/input";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { useState } from "react";
import { useNow } from "@/components/useNow";
import {
	customTimeProblem,
	formatSendAt,
	fromDateTimeLocal,
	type SchedulePresetId,
	schedulePresets,
	toDateTimeLocal,
} from "./scheduleTimes";

const HOUR = 3_600_000;

const PRESET_LABELS: Record<SchedulePresetId, MessageKey> = {
	"30m": "chat.sendLater.in30Minutes",
	"1h": "chat.sendLater.in1Hour",
	"3h": "chat.sendLater.in3Hours",
	tomorrowMorning: "chat.sendLater.tomorrowMorning",
};

const PROBLEM_LABELS = {
	invalid: "chat.sendLater.invalid",
	past: "chat.sendLater.past",
	tooFar: "chat.sendLater.tooFar",
} as const satisfies Record<string, MessageKey>;

const ROW =
	"group flex w-full items-baseline justify-between gap-8 rounded-sm px-8 py-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset disabled:pointer-events-none";

export interface SendLaterMenuProps {
	disabled: boolean;
	/** Pins the clock (tests). */
	now?: number;
	onPick: (sendAt: number) => void;
	onBack?: () => void;
}

/** The send menu's "Send later" view: quick picks plus a custom local time. */
export function SendLaterMenu({ disabled, now: pinnedNow, onPick, onBack }: SendLaterMenuProps) {
	const t = useT();
	const locale = localeOf(t);
	const clock = useNow();
	const now = pinnedNow ?? clock;
	const [custom, setCustom] = useState(() => toDateTimeLocal(now + HOUR));

	const customAt = fromDateTimeLocal(custom);
	const problem =
		customAt === null ? (custom ? "invalid" : null) : customTimeProblem(customAt, now);
	const pickCustom = () => {
		if (customAt === null || customTimeProblem(customAt, pinnedNow ?? Date.now()) !== null) return;
		onPick(customAt);
	};
	return (
		<div data-testid="send-later" className="flex flex-col gap-2">
			<div className="flex min-h-28 items-center gap-6 px-4">
				{onBack ? (
					<IconButton
						icon={Back}
						size="s"
						data-testid="send-later-back"
						label={t("common.back")}
						onClick={onBack}
					/>
				) : (
					<Clock className="ml-4 size-14 shrink-0 text-text-muted" aria-hidden />
				)}
				<span className="text-text-default tr-text-ui">{t("chat.sendLater.title")}</span>
			</div>
			{schedulePresets(now).map((preset) => (
				<button
					key={preset.id}
					type="button"
					data-testid={`send-later-${preset.id}`}
					disabled={disabled}
					onClick={() => onPick(preset.sendAt)}
					className={ROW}
				>
					<span className="text-text-default tr-text-ui group-disabled:text-control-disabled-text">
						{t(PRESET_LABELS[preset.id])}
					</span>
					<span className="shrink-0 text-text-muted tr-text-metadata group-disabled:text-control-disabled-text">
						{formatSendAt(preset.sendAt, now, locale)}
					</span>
				</button>
			))}
			<div className="mt-4 flex flex-col gap-6 border-border-muted border-t px-8 pt-8 pb-4">
				<label htmlFor="send-later-custom" className="text-text-muted tr-text-metadata">
					{t("chat.sendLater.custom")}
				</label>
				<div className="flex items-center gap-6">
					<input
						id="send-later-custom"
						data-testid="send-later-custom"
						type="datetime-local"
						value={custom}
						min={toDateTimeLocal(now)}
						max={toDateTimeLocal(now + SCHEDULED_SEND_MAX_AHEAD_MS)}
						aria-invalid={problem !== null || undefined}
						onChange={(event) => setCustom(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.key !== "Enter" || isImeComposing(event.nativeEvent)) return;
							event.preventDefault();
							pickCustom();
						}}
						className={inputClass("m", "min-w-0 flex-1")}
					/>
					<Button
						size="m"
						data-testid="send-later-schedule"
						disabled={disabled || customAt === null || problem !== null}
						onClick={pickCustom}
					>
						{t("chat.sendLater.schedule")}
					</Button>
				</div>
				{problem ? (
					<span data-testid="send-later-problem" className="text-feedback-warning tr-text-metadata">
						{t(PROBLEM_LABELS[problem])}
					</span>
				) : null}
				<span className="text-text-muted tr-text-metadata">{t("chat.sendLater.hint")}</span>
			</div>
		</div>
	);
}
