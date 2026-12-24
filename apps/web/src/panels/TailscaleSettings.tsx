import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import {
	type AccessTailscaleParams,
	type AccessTailscaleSettings,
	type AccessTailscaleStatus,
	normalizeTailnetLogin,
	TAILNET_APPROVED_ROLE,
	TAILNET_NEW_PEOPLE,
	type TailnetNewPeople,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, t as translate, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { inputClass } from "@thinkrail/ui/input";
import { Switch } from "@thinkrail/ui/switch";
import { type FormEvent, useEffect, useState } from "react";
import { SettingsGroup, SettingsLine, SettingsRow } from "@/settingsKit";
import { toast } from "@/store";
import { errorText, getTransport } from "@/transport";
import { ROLE_COPY } from "./InviteDialog";
import { SETTING, settingProps } from "./settingsCatalog";

const NEW_PEOPLE_COPY: { readonly [K in TailnetNewPeople]: MessageKey } = {
	ask: "settings.people.tailscale.newPeople.ask",
	viewer: "settings.people.tailscale.newPeople.viewer",
	prompter: "settings.people.tailscale.newPeople.prompter",
	full: "settings.people.tailscale.newPeople.full",
};

function newPeopleHint(t: Translator, choice: TailnetNewPeople): string {
	return choice === "ask"
		? t("settings.people.tailscale.newPeople.askHint", {
				role: t(ROLE_COPY[TAILNET_APPROVED_ROLE].label),
			})
		: t(ROLE_COPY[choice].hint);
}

function statusText(t: Translator, status: AccessTailscaleStatus | null): string {
	if (status === null) return t("settings.people.tailscale.checking");
	if (!status.available) return t("settings.people.tailscale.notRunning");
	if (status.selfDnsName && status.tailnet) {
		return t("settings.people.tailscale.running", {
			name: status.selfDnsName,
			tailnet: status.tailnet,
		});
	}
	return t("settings.people.tailscale.runningUnnamed");
}

/** The owner's logins from a comma- or space-separated list, or null when one is not a login. */
export function parseTailnetLogins(text: string): string[] | null {
	const logins = text
		.split(/[\s,]+/)
		.filter(Boolean)
		.map(normalizeTailnetLogin);
	return logins.every((login): login is string => login !== null) ? [...new Set(logins)] : null;
}

function NewPeopleMenu({
	value,
	disabled,
	onChange,
}: {
	value: TailnetNewPeople;
	disabled: boolean;
	onChange: (value: TailnetNewPeople) => void;
}) {
	const t = useT();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size="m"
					iconRight={RiArrowDownSLine}
					tabIndex={0}
					disabled={disabled}
					data-testid="access-tailscale-new-people"
				>
					{t(NEW_PEOPLE_COPY[value])}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-[18rem]">
				<DropdownMenuRadioGroup
					value={value}
					onValueChange={(next) => {
						const choice = TAILNET_NEW_PEOPLE.find((candidate) => candidate === next);
						if (choice && choice !== value) onChange(choice);
					}}
				>
					{TAILNET_NEW_PEOPLE.map((candidate) => (
						<DropdownMenuRadioItem
							key={candidate}
							value={candidate}
							data-testid={`access-tailscale-new-people-${candidate}`}
							className="items-start"
						>
							{candidate === value ? (
								<RiCheckLine className="mt-2" />
							) : (
								<span aria-hidden className="size-14 shrink-0" />
							)}
							<span className="flex flex-col gap-2">
								<span>{t(NEW_PEOPLE_COPY[candidate])}</span>
								<span className="text-text-muted tr-text-metadata">
									{newPeopleHint(t, candidate)}
								</span>
							</span>
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function OwnerLoginsField({
	logins,
	disabled,
	onSave,
}: {
	logins: readonly string[];
	disabled: boolean;
	onSave: (logins: string[]) => void;
}) {
	const t = useT();
	const saved = logins.join(", ");
	const [value, setValue] = useState(saved);
	const parsed = parseTailnetLogins(value);
	const unchanged = parsed !== null && parsed.join(", ") === saved;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (parsed && !unchanged && !disabled) onSave(parsed);
	};
	return (
		<form className="flex w-full flex-wrap items-center gap-8" onSubmit={submit}>
			<input
				data-testid="access-tailscale-owner-logins"
				aria-label={t("settings.people.tailscale.ownerLogins.label")}
				autoComplete="off"
				spellCheck={false}
				placeholder={t("settings.people.tailscale.ownerLogins.placeholder")}
				value={value}
				disabled={disabled}
				aria-invalid={parsed === null}
				onChange={(event) => setValue(event.target.value)}
				className={inputClass("l", "min-w-0 flex-1")}
			/>
			<Button
				type="submit"
				variant="outline"
				size="m"
				tabIndex={0}
				data-testid="access-tailscale-owner-logins-save"
				disabled={disabled || parsed === null || unchanged}
			>
				{t("common.save")}
			</Button>
		</form>
	);
}

export interface TailscalePanelProps {
	readonly status: AccessTailscaleStatus | null;
	readonly settings: AccessTailscaleSettings;
	readonly ownerLogins: readonly string[];
	/** The host runs behind another proxy, where it refuses to trust serve. */
	readonly behindProxy: boolean;
	readonly onChange: (params: AccessTailscaleParams) => void;
}

/** People & devices → Tailscale: what the host detects, the mode, and who new tailnet logins become. */
export function TailscalePanel({
	status,
	settings,
	ownerLogins,
	behindProxy,
	onChange,
}: TailscalePanelProps) {
	const t = useT();
	return (
		<SettingsGroup
			title={t("settings.people.tailscale.title")}
			description={t("settings.people.tailscale.description")}
			testId="access-tailscale-group"
		>
			<SettingsLine rowId="tailscale-status" testId="access-tailscale-status" className="py-8">
				<p data-available={status?.available} className="tr-text-metadata text-text-muted">
					{statusText(t, status)}
				</p>
			</SettingsLine>
			<SettingsRow
				{...settingProps(t, SETTING.tailscaleIdentity)}
				control={
					<Switch
						checked={settings.enabled}
						label={t("settings.people.tailscale.identity.label")}
						testId="access-tailscale-toggle"
						tabIndex={0}
						onCheckedChange={(enabled) => onChange({ enabled })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.tailscaleNewPeople)}
				nested
				control={
					<NewPeopleMenu
						value={settings.newPeople}
						disabled={!settings.enabled}
						onChange={(newPeople) => onChange({ newPeople })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.tailscaleOwnerLogins)}
				nested
				layout="stacked"
				control={
					<OwnerLoginsField
						key={ownerLogins.join(",")}
						logins={ownerLogins}
						disabled={!settings.enabled}
						onSave={(logins) => onChange({ ownerLogins: logins })}
					/>
				}
			/>
			<SettingsRow
				{...settingProps(t, SETTING.tailscaleServe)}
				{...(behindProxy ? { description: t("settings.people.tailscale.serve.behindProxy") } : {})}
				nested
				control={
					<Switch
						checked={settings.serve}
						label={t("settings.people.tailscale.serve.label")}
						testId="access-tailscale-serve"
						tabIndex={0}
						disabled={!settings.enabled || behindProxy}
						onCheckedChange={(serve) => onChange({ serve })}
					/>
				}
			/>
		</SettingsGroup>
	);
}

function saveTailscale(params: AccessTailscaleParams): void {
	getTransport()
		.request("access.setTailscale", params)
		.catch((err: unknown) =>
			toast.error(
				errorText(err, translate("settings.people.actionFailed")),
				translate("settings.people.actionFailed"),
			),
		);
}

function useTailscaleStatus(): AccessTailscaleStatus | null {
	const [status, setStatus] = useState<AccessTailscaleStatus | null>(null);
	useEffect(() => {
		let cancelled = false;
		getTransport()
			.request("access.tailscaleStatus", {})
			.then((next) => {
				if (!cancelled) setStatus(next);
			})
			.catch(() => {
				if (!cancelled) setStatus({ available: false });
			});
		return () => {
			cancelled = true;
		};
	}, []);
	return status;
}

/** The Tailscale panel over the wire: the host's detection on open, each change through `access.setTailscale`. */
export function TailscaleSettings({
	settings,
	ownerLogins,
	behindProxy,
}: Pick<TailscalePanelProps, "settings" | "ownerLogins" | "behindProxy">) {
	const status = useTailscaleStatus();
	return (
		<TailscalePanel
			status={status}
			settings={settings}
			ownerLogins={ownerLogins}
			behindProxy={behindProxy}
			onChange={saveTailscale}
		/>
	);
}
