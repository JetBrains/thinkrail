import { DEFAULT_CONFIG, PUSH_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Switch } from "@thinkrail/ui/switch";
import { useEffect, useState } from "react";
import {
	browserWebPush,
	type NotificationChannel,
	type NotificationPermissionState,
	selectNotificationChannel,
	type WebPushDevice,
	type WebPushState,
	webPushDevice,
} from "@/notifications";
import { SETTINGS_ROWS, SettingsNotice, SettingsPage, SettingsRow } from "@/settingsKit";
import { toast, useAppStore } from "@/store";
import { errorText, getTransport } from "@/transport";
import { saveSettings } from "./saveSettings";
import { isConfigDefault } from "./settingDefaults";
import { SETTING, settingProps } from "./settingsCatalog";

export function NotificationPermissionNotice({
	permission,
	onAllow,
}: {
	permission: NotificationPermissionState;
	onAllow: () => void;
}) {
	const t = useT();
	if (permission === "default") {
		return (
			<div className="py-settings-row-inset">
				<SettingsNotice
					variant="info"
					rowId="notifications-permission"
					testId="notifications-permission-prompt"
					action={
						<Button
							variant="outline"
							size="m"
							tabIndex={0}
							data-testid="notifications-allow"
							onClick={onAllow}
						>
							{t("settings.notifications.allowInBrowser")}
						</Button>
					}
				>
					{t("settings.notifications.notGranted")}
				</SettingsNotice>
			</div>
		);
	}
	if (permission === "unsupported") {
		return (
			<div className="py-settings-row-inset">
				<SettingsNotice variant="warning" testId="notifications-permission-warning">
					{t("settings.notifications.unsupported")}
				</SettingsNotice>
			</div>
		);
	}
	if (permission === "denied") {
		return (
			<div className="py-settings-row-inset">
				<SettingsNotice variant="warning" testId="notifications-permission-warning">
					<p>{t("settings.notifications.blocked")}</p>
					<div data-testid="notifications-how-to-enable" className="mt-8 flex flex-col gap-4">
						<p className="text-text-default tr-text-metadata">
							{t("settings.notifications.howToEnable")}
						</p>
						<ol className="ml-24 list-decimal space-y-4 text-text-muted tr-text-metadata">
							<li>{t("settings.notifications.step.lock")}</li>
							<li>{t("settings.notifications.step.find")}</li>
							<li>{t("settings.notifications.step.allow")}</li>
							<li>{t("settings.notifications.step.refresh")}</li>
						</ol>
					</div>
				</SettingsNotice>
			</div>
		);
	}
	return null;
}

function thisDevicePush(): WebPushDevice | null {
	const env = browserWebPush();
	if (!env) return null;
	return webPushDevice(
		{
			vapidKey: () => getTransport().request("push.vapidKey", {}),
			subscribe: (subscription) =>
				getTransport()
					.request("push.subscribe", { subscription })
					.then(() => {}),
			unsubscribe: (endpoint) =>
				getTransport()
					.request("push.unsubscribe", { endpoint })
					.then(() => {}),
			test: (endpoint) => getTransport().request("push.test", { endpoint }),
		},
		env,
	);
}

function sendTestPush(device: WebPushDevice, failed: string, sent: string): void {
	device
		.test()
		.then((result) => (result.sent > 0 ? toast.success(sent) : toast.error(failed)))
		.catch((err: unknown) => toast.error(errorText(err, failed)));
}

function PushToThisDevice({ onChanged }: { onChanged: () => void }) {
	const t = useT();
	const isDevice = useAppStore((s) => s.accessPrincipal?.kind === "person");
	const [device] = useState(thisDevicePush);
	const [state, setState] = useState<WebPushState | null>(null);
	const [busy, setBusy] = useState(false);
	const usable = device !== null && isDevice;

	useEffect(() => {
		if (!device || !isDevice) return;
		let cancelled = false;
		device
			.state()
			.then((next) => {
				if (!cancelled) setState(next);
			})
			.catch(() => {
				if (!cancelled) setState("off");
			});
		return () => {
			cancelled = true;
		};
	}, [device, isDevice]);

	const toggle = (on: boolean) => {
		if (!device || busy) return;
		setBusy(true);
		const failed = t("settings.notifications.push.failed");
		(on ? device.subscribe() : device.unsubscribe())
			.then(setState)
			.catch((err: unknown) => toast.error(errorText(err, failed), failed))
			.finally(() => {
				setBusy(false);
				onChanged();
			});
	};

	const description = !device
		? t("settings.notifications.push.unsupported")
		: !isDevice
			? t("settings.notifications.push.noDevice")
			: state === "denied"
				? t("settings.notifications.push.blocked")
				: t(SETTING.webPush.description);

	return (
		<SettingsRow
			{...settingProps(t, SETTING.webPush)}
			description={description}
			testId="web-push-row"
			control={
				<div className="flex items-center gap-8">
					{device && isDevice && state === "on" ? (
						<Button
							variant="outline"
							size="m"
							tabIndex={0}
							data-testid="web-push-test"
							onClick={() =>
								sendTestPush(
									device,
									t("settings.notifications.push.testFailed"),
									t("settings.notifications.push.testSent"),
								)
							}
						>
							{t("settings.notifications.push.test")}
						</Button>
					) : null}
					<Switch
						checked={usable && state === "on"}
						disabled={!usable || busy || state === null || state === "denied"}
						label={t(SETTING.webPush.label)}
						testId="web-push-toggle"
						tabIndex={0}
						onCheckedChange={toggle}
					/>
				</div>
			}
		/>
	);
}

export function NotificationsSettings() {
	const t = useT();
	const enabled = useAppStore((s) => s.notificationsEnabled);
	const [channelKind] = useState<NotificationChannel["kind"]>(
		() => selectNotificationChannel().kind,
	);
	const [permission, setPermission] = useState<NotificationPermissionState>(() =>
		selectNotificationChannel().permission(),
	);

	const refreshPermission = () => setPermission(selectNotificationChannel().permission());

	useEffect(() => {
		const refresh = () => setPermission(selectNotificationChannel().permission());
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, []);

	const requestPermission = () => {
		void selectNotificationChannel()
			.requestPermission()
			.then((result) => {
				setPermission(result);
				if (result === "denied") {
					toast.error(
						t("settings.notifications.blockedToast"),
						t("settings.notifications.blockedToastTitle"),
					);
				}
			});
	};

	const setEnabled = (notificationsEnabled: boolean) => {
		void saveSettings({ notificationsEnabled }, t("settings.notifications.changeFailed"));
		if (notificationsEnabled && permission === "default") {
			requestPermission();
		}
	};

	const browserPermission = enabled && channelKind === "browser" ? permission : "granted";
	const pushAvailable = useAppStore((s) => (s.protocolVersion ?? 0) >= PUSH_PROTOCOL_VERSION);

	return (
		<SettingsPage
			title={t("settings.nav.notifications")}
			description={t("settings.notifications.browserDescription")}
			testId="settings-notifications"
		>
			<div className={SETTINGS_ROWS}>
				<SettingsRow
					{...settingProps(t, SETTING.notifications)}
					description={
						channelKind === "os"
							? t("settings.notifications.osDescription")
							: t("settings.notifications.browserDelivery")
					}
					reset={{
						changed: !isConfigDefault("notificationsEnabled", enabled),
						onReset: () => setEnabled(DEFAULT_CONFIG.notificationsEnabled),
					}}
					control={
						<Switch
							checked={enabled}
							label={t(SETTING.notifications.label)}
							testId="notifications-toggle"
							tabIndex={0}
							onCheckedChange={setEnabled}
						/>
					}
				/>
				<NotificationPermissionNotice permission={browserPermission} onAllow={requestPermission} />
				{pushAvailable ? <PushToThisDevice onChanged={refreshPermission} /> : null}
			</div>
		</SettingsPage>
	);
}
