import {
	type AccessRelayLink,
	type AccessRelayLinkParams,
	type AccessRelayStatus,
	parseRelayUrl,
	RELAY_UNPAIR_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { t as translate, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { inputClass } from "@thinkrail/ui/input";
import { type FormEvent, useState } from "react";
import { SettingsGroup, SettingsLine, SettingsRow } from "@/settingsKit";
import { toast } from "@/store";
import { errorText, getTransport } from "@/transport";
import { SETTING, settingProps } from "./settingsCatalog";

const STATUS_COPY: { readonly [K in AccessRelayStatus]: MessageKey } = {
	connecting: "settings.people.relay.status.connecting",
	connected: "settings.people.relay.status.connected",
	retrying: "settings.people.relay.status.retrying",
	refused: "settings.people.relay.status.refused",
	mismatch: "settings.people.relay.status.mismatch",
	replaced: "settings.people.relay.status.replaced",
};

function RelayForm({
	initialUrl,
	onSubmit,
}: {
	initialUrl: string;
	onSubmit: (params: AccessRelayLinkParams) => void;
}) {
	const t = useT();
	const [url, setUrl] = useState(initialUrl);
	const [token, setToken] = useState("");
	const valid = parseRelayUrl(url) !== null;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!valid) return;
		const trimmed = token.trim();
		onSubmit(trimmed ? { url: url.trim(), token: trimmed } : { url: url.trim() });
	};
	return (
		<form className="flex w-full flex-wrap items-center gap-8" onSubmit={submit}>
			<input
				data-testid="access-relay-url"
				aria-label={t("settings.people.relay.url.label")}
				autoComplete="off"
				spellCheck={false}
				placeholder={t("settings.people.relay.url.placeholder")}
				value={url}
				aria-invalid={url.trim() !== "" && !valid}
				onChange={(event) => setUrl(event.target.value)}
				className={inputClass("l", "min-w-0 flex-[2]")}
			/>
			<input
				data-testid="access-relay-token"
				aria-label={t("settings.people.relay.token.label")}
				autoComplete="off"
				spellCheck={false}
				placeholder={t("settings.people.relay.token.placeholder")}
				value={token}
				onChange={(event) => setToken(event.target.value)}
				className={inputClass("l", "min-w-0 flex-1")}
			/>
			<Button
				type="submit"
				variant="outline"
				size="m"
				tabIndex={0}
				data-testid="access-relay-connect"
				disabled={!valid}
			>
				{t("settings.people.relay.connect")}
			</Button>
		</form>
	);
}

export interface RelayPanelProps {
	readonly relay: AccessRelayLink | undefined;
	readonly onLink: (params: AccessRelayLinkParams) => void;
	readonly onUnlink: () => void;
	/** Absent for a host older than `RELAY_UNPAIR_PROTOCOL_VERSION`, which cannot ask its relay. */
	readonly onUnpair?: () => void;
}

/** People & devices → Remote access: the relay this host is reachable through, and how it stands. */
export function RelayPanel({ relay, onLink, onUnlink, onUnpair }: RelayPanelProps) {
	const t = useT();
	return (
		<SettingsGroup
			title={t("settings.people.relay.title")}
			description={t("settings.people.relay.description")}
			testId="access-relay-group"
		>
			{relay ? (
				<SettingsLine rowId="relay-status" testId="access-relay-status" className="py-8">
					<div className="flex min-w-0 flex-col gap-2">
						<p
							data-status={relay.status}
							className="wrap-anywhere tr-text-metadata text-text-muted"
						>
							{t(STATUS_COPY[relay.status], { url: relay.browserUrl ?? relay.url })}
						</p>
						{relay.status === "connected" && relay.clientUrl ? (
							<p className="wrap-anywhere tr-text-metadata text-text-muted">
								{t("settings.people.relay.clients", { url: relay.clientUrl })}
							</p>
						) : null}
						{relay.status === "replaced" ? (
							<Button
								variant="outline"
								size="m"
								tabIndex={0}
								className="self-start"
								data-testid="access-relay-take-back"
								onClick={() => onLink({ url: relay.url })}
							>
								{t("settings.people.relay.takeBack")}
							</Button>
						) : null}
					</div>
				</SettingsLine>
			) : null}
			<SettingsRow
				{...settingProps(t, SETTING.relayLink)}
				layout="stacked"
				control={
					<RelayForm key={relay?.url ?? ""} initialUrl={relay?.url ?? ""} onSubmit={onLink} />
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.relayUnlink)}
				sides={
					<Button
						variant="outline"
						size="m"
						tabIndex={0}
						data-testid="access-relay-unlink"
						disabled={!relay}
						onClick={onUnlink}
					>
						{t("settings.people.relay.unlink.button")}
					</Button>
				}
			/>
			{onUnpair ? (
				<SettingsRow
					{...settingProps(t, SETTING.relayUnpair)}
					sides={
						<Button
							variant="outline"
							size="m"
							tone="danger"
							tabIndex={0}
							data-testid="access-relay-unpair"
							disabled={relay?.status !== "connected"}
							onClick={onUnpair}
						>
							{t("settings.people.relay.unpair.button")}
						</Button>
					}
				/>
			) : null}
		</SettingsGroup>
	);
}

function failed(err: unknown): void {
	toast.error(
		errorText(err, translate("settings.people.actionFailed")),
		translate("settings.people.actionFailed"),
	);
}

/** The relay panel over the wire: `access.relayLink` / `access.relayUnlink` / `access.relayUnpair`; `access.changed` brings the status. */
export function RelaySettings({
	relay,
	protocolVersion,
}: {
	relay: AccessRelayLink | undefined;
	protocolVersion: number;
}) {
	return (
		<RelayPanel
			relay={relay}
			onLink={(params) => {
				getTransport().request("access.relayLink", params).catch(failed);
			}}
			onUnlink={() => {
				getTransport().request("access.relayUnlink", {}).catch(failed);
			}}
			{...(protocolVersion >= RELAY_UNPAIR_PROTOCOL_VERSION
				? {
						onUnpair: () => {
							getTransport().request("access.relayUnpair", {}).catch(failed);
						},
					}
				: {})}
		/>
	);
}
