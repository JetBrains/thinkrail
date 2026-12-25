import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";

const EXPIRIES: readonly { minutes: number; label: MessageKey }[] = [
	{ minutes: 10, label: "settings.people.inviteDialog.expiry10m" },
	{ minutes: 60, label: "settings.people.inviteDialog.expiry1h" },
	{ minutes: 24 * 60, label: "settings.people.inviteDialog.expiry1d" },
	{ minutes: 7 * 24 * 60, label: "settings.people.inviteDialog.expiry7d" },
];

export const DEFAULT_INVITE_MINUTES = 24 * 60;

/** How long an invite link works, in minutes. */
export function InviteExpiry({
	minutes,
	onChange,
}: {
	minutes: number;
	onChange: (minutes: number) => void;
}) {
	const t = useT();
	return (
		<div className="flex flex-col gap-4">
			<span className="tr-title-compact text-text-default">
				{t("settings.people.inviteDialog.expiry")}
			</span>
			<div className="flex flex-wrap gap-4 self-start rounded-sm border border-border-muted p-2">
				{EXPIRIES.map((expiry) => (
					<ToggleSegment
						key={expiry.minutes}
						testid={`invite-expiry-${expiry.minutes}`}
						label={t(expiry.label)}
						active={minutes === expiry.minutes}
						onClick={() => onChange(expiry.minutes)}
					/>
				))}
			</div>
		</div>
	);
}
