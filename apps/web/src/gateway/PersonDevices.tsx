import type { AccessDevice, AccessPerson } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { useState } from "react";
import type { GatewayAct } from "./GatewayAdmin";
import { ConfirmAction, CopyLink, formatTime } from "./parts";

/** The browsers one person signs in with, and the link just made to add another. */
export function PersonDevices({
	person,
	link,
	act,
}: {
	person: AccessPerson;
	link: string | null;
	act: GatewayAct;
}) {
	const t = useT();
	const [revoking, setRevoking] = useState<AccessDevice | null>(null);
	const lastOfFirstAdmin = person.owner && person.devices.length === 1;
	return (
		<div className="flex w-full flex-col gap-8">
			<ul className="flex flex-col gap-4">
				{person.devices.map((device) => (
					<li
						key={device.id}
						data-testid="gateway-device"
						className="flex min-h-24 items-center justify-between gap-8"
					>
						<span className="min-w-0 wrap-anywhere tr-text-metadata text-text-muted">
							{t("gateway.devices.lastSeen", {
								name: device.name,
								time: formatTime(t, device.lastSeenAt ?? device.createdAt),
							})}
						</span>
						{lastOfFirstAdmin ? null : (
							<Button
								variant="ghost"
								tone="danger"
								size="m"
								data-testid="gateway-device-revoke"
								onClick={() => setRevoking(device)}
							>
								{t("gateway.devices.revoke")}
							</Button>
						)}
					</li>
				))}
			</ul>
			{link ? (
				<div className="flex flex-col gap-4">
					<p className="tr-text-ui text-text-default">{t("gateway.devices.addHint")}</p>
					<CopyLink link={link} />
				</div>
			) : null}
			{revoking ? (
				<ConfirmAction
					testId="gateway-revoke"
					title={t("gateway.devices.revokeTitle", { name: revoking.name })}
					description={t("gateway.devices.revokeDescription", { person: person.name })}
					confirmLabel={t("gateway.devices.revoke")}
					onCancel={() => setRevoking(null)}
					onConfirm={() => {
						act("revoke-device", { deviceId: revoking.id });
						setRevoking(null);
					}}
				/>
			) : null}
		</div>
	);
}
