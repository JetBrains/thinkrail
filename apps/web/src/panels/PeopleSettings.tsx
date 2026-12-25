import {
	RiArrowDownSLine,
	RiCheckLine,
	RiDeleteBin6Line,
	RiEditLine,
	RiForbidLine,
	RiLinkUnlinkM,
} from "@remixicon/react";
import {
	ACCESS_ROLES,
	ACCESS_SCOPE_KINDS,
	type AccessDevice,
	type AccessInviteSummary,
	type AccessPerson,
	type AccessRole,
	type AccessScope,
	type AccessScopeKind,
	type AccessState,
	normalizeAccessName,
	OWNER_TOKEN_PARAM,
	type PendingJoin,
	RELAY_PROTOCOL_VERSION,
	TAILSCALE_PROTOCOL_VERSION,
	type WsMethodName,
	type WsParams,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, t as translate, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { inputClass } from "@thinkrail/ui/input";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { cn } from "@thinkrail/ui/utils";
import { type FormEvent, useEffect, useState } from "react";
import { useNow } from "@/components/useNow";
import { relativeTime } from "@/lib";
import {
	SETTINGS_LIST_PRIMARY,
	SETTINGS_LIST_ROW,
	SETTINGS_TAG,
	SettingsGroup,
	SettingsLine,
	SettingsList,
	SettingsPage,
	SettingsRow,
	SettingsSubheading,
	useSettingsListRow,
} from "@/settingsKit";
import { selectOwnPerson, toast, useAppStore } from "@/store";
import { errorText, getTransport } from "@/transport";
import { ConfirmDialog } from "./ConfirmDialog";
import { expiryText, InviteDialog, type InviteTarget, ROLE_COPY } from "./InviteDialog";
import { RelaySettings } from "./RelaySettings";
import { SETTING, settingProps } from "./settingsCatalog";
import { TailscaleSettings } from "./TailscaleSettings";

type AccessCommand = Extract<
	WsMethodName,
	| "access.cancelInvite"
	| "access.approveJoin"
	| "access.denyJoin"
	| "access.renamePerson"
	| "access.renameDevice"
	| "access.setRole"
	| "access.revokeDevice"
	| "access.removePerson"
>;

/** Sends a change; the host's `access.changed` push redraws the section, so only a failure is handled. */
function send<M extends AccessCommand>(method: M, params: WsParams<M>): void {
	getTransport()
		.request(method, params)
		.catch((err: unknown) =>
			toast.error(
				errorText(err, translate("settings.people.actionFailed")),
				translate("settings.people.actionFailed"),
			),
		);
}

function rotateOwnerToken(): void {
	getTransport()
		.request("access.rotateOwnerToken", {})
		.then(({ token }) => {
			location.replace(`/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(token)}${location.hash}`);
		})
		.catch((err: unknown) =>
			toast.error(
				errorText(err, translate("settings.people.actionFailed")),
				translate("settings.people.actionFailed"),
			),
		);
}

function useAccessState(attempt: number): { state: AccessState | null; failed: boolean } {
	const state = useAppStore((s) => s.accessState);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (useAppStore.getState().accessState) return;
		let cancelled = false;
		setFailed(false);
		getTransport()
			.request("access.state", {})
			.then((loaded) => {
				if (!cancelled) useAppStore.getState().installAccessState(loaded);
			})
			.catch(() => {
				if (!cancelled) setFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [attempt]);
	return { state, failed: failed && state === null };
}

const SHARE_COPY = {
	session: "settings.people.shares.session",
	workspace: "settings.people.shares.workspace",
	project: "settings.people.shares.project",
} as const satisfies Record<AccessScopeKind, MessageKey>;

/** What a request or an invite asks for: "1 chat: Prompter", or the whole host. */
function accessText(t: Translator, role: AccessRole, scope: AccessScope | undefined): string {
	const label = t(ROLE_COPY[role].label);
	return scope
		? t(SHARE_COPY[scope.kind], { count: 1, role: label })
		: t("settings.people.shares.host", { role: label });
}

function sharesText(t: Translator, person: AccessPerson): string[] {
	const grants = person.grants ?? [];
	return ACCESS_SCOPE_KINDS.flatMap((kind) =>
		ACCESS_ROLES.flatMap((role) => {
			const count = grants.filter((g) => g.scope.kind === kind && g.role === role).length;
			return count === 0 ? [] : [t(SHARE_COPY[kind], { count, role: t(ROLE_COPY[role].label) })];
		}),
	);
}

type Rename = { readonly kind: "person" | "device"; readonly id: string; readonly name: string };
type Confirm =
	| { readonly kind: "remove"; readonly person: AccessPerson }
	| { readonly kind: "revoke"; readonly device: AccessDevice }
	| { readonly kind: "rotate" }
	| {
			readonly kind: "hostRole";
			readonly personId: string;
			readonly name: string;
			readonly role: AccessRole;
	  }
	| { readonly kind: "makeOwner"; readonly personId: string; readonly name: string }
	| { readonly kind: "approveOwner"; readonly joinId: string; readonly name: string };

function confirmTitle(t: Translator, confirm: Confirm | null): string {
	switch (confirm?.kind) {
		case "remove":
			return t("settings.people.removeTitle", { name: confirm.person.name });
		case "revoke":
			return t("settings.people.revokeTitle", { name: confirm.device.name });
		case "hostRole":
			return t("settings.people.hostRoleTitle", { name: confirm.name });
		case "makeOwner":
		case "approveOwner":
			return t("settings.people.makeOwnerTitle", { name: confirm.name });
		default:
			return t("settings.people.ownerToken.confirmTitle");
	}
}

function confirmDescription(t: Translator, confirm: Confirm | null): string {
	switch (confirm?.kind) {
		case "remove":
			return t("settings.people.removeDescription");
		case "revoke":
			return t("settings.people.revokeDescription");
		case "hostRole":
			return t("settings.people.hostRoleDescription", {
				name: confirm.name,
				role: t(ROLE_COPY[confirm.role].label),
			});
		case "makeOwner":
		case "approveOwner":
			return t("settings.people.makeOwnerDescription");
		default:
			return t("settings.people.ownerToken.confirmDescription");
	}
}

function confirmLabel(t: Translator, confirm: Confirm | null): string {
	switch (confirm?.kind) {
		case "remove":
			return t("common.remove");
		case "revoke":
			return t("settings.people.revoke");
		case "hostRole":
			return t("settings.people.hostRoleConfirm");
		case "makeOwner":
		case "approveOwner":
			return t("settings.people.makeOwner");
		default:
			return t("settings.people.ownerToken.rotate");
	}
}

function NameDialog({ rename, onClose }: { rename: Rename; onClose: () => void }) {
	const t = useT();
	const [value, setValue] = useState(rename.name);
	const name = normalizeAccessName(value);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!name) return;
		if (rename.kind === "person") send("access.renamePerson", { personId: rename.id, name });
		else send("access.renameDevice", { deviceId: rename.id, name });
		onClose();
	};
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent data-testid="access-rename-dialog" size="xs" className="gap-12">
				<DialogHeader>
					<DialogTitle>
						{t(
							rename.kind === "person"
								? "settings.people.renamePersonTitle"
								: "settings.people.renameDeviceTitle",
						)}
					</DialogTitle>
				</DialogHeader>
				<form className="flex flex-col gap-12" onSubmit={submit}>
					<label className="flex flex-col gap-4">
						<span className="tr-title-compact text-text-default">
							{t("settings.people.nameLabel")}
						</span>
						<input
							data-testid="access-rename-input"
							autoComplete="off"
							spellCheck={false}
							value={value}
							aria-invalid={name === null}
							onChange={(event) => setValue(event.target.value)}
							className={inputClass("l", "w-full min-w-0")}
						/>
					</label>
					<DialogFooter>
						<Button variant="outline" tabIndex={0} onClick={onClose}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" tabIndex={0} data-testid="access-rename-save" disabled={!name}>
							{t("common.save")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function RoleMenu({
	person,
	sideProps,
	onConfirmRole,
}: {
	person: AccessPerson;
	sideProps: { readonly tabIndex: number };
	onConfirmRole: (role: AccessRole) => void;
}) {
	const t = useT();
	const { role } = person;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size="m"
					iconRight={RiArrowDownSLine}
					{...sideProps}
					data-testid="access-role-menu"
				>
					{t(role ? ROLE_COPY[role].label : "settings.people.giveRole")}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-[18rem]">
				<DropdownMenuRadioGroup
					value={role ?? ""}
					onValueChange={(value) => {
						const next = ACCESS_ROLES.find((candidate) => candidate === value);
						if (!next || next === role) return;
						if (next === "owner" || role === null) onConfirmRole(next);
						else send("access.setRole", { personId: person.id, role: next });
					}}
				>
					{ACCESS_ROLES.map((candidate) => (
						<DropdownMenuRadioItem
							key={candidate}
							value={candidate}
							data-testid={`access-role-${candidate}`}
							className="items-start"
						>
							{candidate === role ? (
								<RiCheckLine className="mt-2" />
							) : (
								<span aria-hidden className="size-14 shrink-0" />
							)}
							<span className="flex flex-col gap-2">
								<span>{t(ROLE_COPY[candidate].label)}</span>
								<span className="text-text-muted tr-text-metadata">
									{t(ROLE_COPY[candidate].hint)}
								</span>
							</span>
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function PersonRow({
	person,
	onRename,
	onRemove,
	onConfirmRole,
}: {
	person: AccessPerson;
	onRename: () => void;
	onRemove: () => void;
	onConfirmRole: (role: AccessRole) => void;
}) {
	const t = useT();
	const devices = t("settings.people.deviceCount", { count: person.devices.length });
	const shares = sharesText(t, person);
	const { rowProps, primaryProps, sideProps } = useSettingsListRow(person.id);
	return (
		<li
			{...rowProps}
			data-testid="access-person"
			data-name={person.name}
			className={SETTINGS_LIST_ROW}
		>
			<button
				type="button"
				{...primaryProps}
				data-testid="access-person-rename"
				className={SETTINGS_LIST_PRIMARY}
				onClick={onRename}
			>
				<span className="flex flex-wrap items-center gap-8">
					<span className="wrap-anywhere tr-text-ui text-text-default">{person.name}</span>
					{person.owner ? (
						<span className={cn(SETTINGS_TAG, "text-primary")}>
							{t("settings.people.ownerTag")}
						</span>
					) : null}
				</span>
				<span className="text-text-muted tr-text-metadata">
					{person.tailnetLogins
						? t("settings.people.personDetailTailnet", {
								devices,
								logins: person.tailnetLogins.join(", "),
							})
						: devices}
				</span>
				{shares.length > 0 ? (
					<span data-testid="access-person-shares" className="text-text-muted tr-text-metadata">
						{shares.join(" · ")}
					</span>
				) : null}
			</button>
			{person.owner ? null : (
				<RoleMenu person={person} sideProps={sideProps} onConfirmRole={onConfirmRole} />
			)}
			<IconButton
				icon={RiEditLine}
				label={t("common.rename")}
				{...sideProps}
				data-testid="access-person-rename-button"
				onClick={onRename}
			/>
			{person.owner ? null : (
				<IconButton
					icon={RiDeleteBin6Line}
					label={t("common.remove")}
					{...sideProps}
					data-testid="access-person-remove"
					onClick={onRemove}
				/>
			)}
		</li>
	);
}

function DeviceRow({
	device,
	now,
	onRename,
	onRevoke,
}: {
	device: AccessDevice;
	now: number;
	onRename: () => void;
	onRevoke: () => void;
}) {
	const t = useT();
	const { rowProps, primaryProps, sideProps } = useSettingsListRow(device.id);
	const added = relativeTime(t, device.createdAt, now);
	return (
		<li
			{...rowProps}
			data-testid="access-device"
			data-name={device.name}
			className={SETTINGS_LIST_ROW}
		>
			<button
				type="button"
				{...primaryProps}
				data-testid="access-device-rename"
				className={SETTINGS_LIST_PRIMARY}
				onClick={onRename}
			>
				<span className="wrap-anywhere tr-text-ui text-text-default">{device.name}</span>
				<span className="text-text-muted tr-text-metadata">
					{device.lastSeenAt === undefined
						? t("settings.people.deviceNeverSeen", { added })
						: t("settings.people.deviceDetail", {
								added,
								seen: relativeTime(t, device.lastSeenAt, now),
							})}
				</span>
			</button>
			<IconButton
				icon={RiEditLine}
				label={t("common.rename")}
				{...sideProps}
				data-testid="access-device-rename-button"
				onClick={onRename}
			/>
			<IconButton
				icon={RiLinkUnlinkM}
				label={t("settings.people.revoke")}
				{...sideProps}
				data-testid="access-device-revoke"
				onClick={onRevoke}
			/>
		</li>
	);
}

function PendingRow({ join, onApproveOwner }: { join: PendingJoin; onApproveOwner: () => void }) {
	const t = useT();
	const { rowProps, sideProps } = useSettingsListRow(join.id);
	return (
		<li
			{...rowProps}
			data-testid="access-pending"
			data-code={join.code}
			className={SETTINGS_LIST_ROW}
		>
			<span className="flex min-w-0 flex-1 flex-col gap-2 px-4">
				<span className="wrap-anywhere tr-text-ui text-text-default">{join.personName}</span>
				<span className="text-text-muted tr-text-metadata">
					{join.tailnetLogin
						? t(
								join.deviceName
									? "settings.people.pendingTailnetDetail"
									: "settings.people.pendingTailnetLoginDetail",
								{
									login: join.tailnetLogin,
									device: join.deviceName,
									role: accessText(t, join.role, join.scope),
								},
							)
						: t("settings.people.pendingDetail", {
								device: join.deviceName,
								role: accessText(t, join.role, join.scope),
							})}
				</span>
			</span>
			{join.code ? (
				<span data-testid="access-pending-code" className="tr-code-text text-text-default">
					{join.code}
				</span>
			) : (
				<span className={cn(SETTINGS_TAG, "text-text-muted")}>
					{t("settings.people.tailscale.tag")}
				</span>
			)}
			<Button
				variant="soft-primary"
				size="m"
				{...sideProps}
				data-testid="access-approve"
				onClick={() =>
					join.role === "owner" && join.forPersonId === undefined
						? onApproveOwner()
						: send("access.approveJoin", { joinId: join.id })
				}
			>
				{t("settings.people.approve")}
			</Button>
			<Button
				variant="outline"
				size="m"
				{...sideProps}
				data-testid="access-deny"
				onClick={() => send("access.denyJoin", { joinId: join.id })}
			>
				{t("settings.people.deny")}
			</Button>
		</li>
	);
}

function InviteRow({
	invite,
	people,
	now,
}: {
	invite: AccessInviteSummary;
	people: readonly AccessPerson[];
	now: number;
}) {
	const t = useT();
	const { rowProps, sideProps } = useSettingsListRow(invite.id);
	const forPerson = people.find((person) => person.id === invite.forPersonId);
	return (
		<li {...rowProps} data-testid="access-invite" className={SETTINGS_LIST_ROW}>
			<span className="flex min-w-0 flex-1 flex-col gap-2 px-4">
				<span className="wrap-anywhere tr-text-ui text-text-default">
					{forPerson
						? t("settings.people.inviteForDevice", { name: forPerson.name })
						: (invite.name ?? t("settings.people.inviteAnyone"))}
				</span>
				<span className="text-text-muted tr-text-metadata">
					{t("settings.people.inviteDetail", {
						role: accessText(t, invite.role, invite.scope),
						time: expiryText(t, invite.expiresAt, now),
					})}
				</span>
			</span>
			<IconButton
				icon={RiForbidLine}
				label={t("settings.people.cancelInvite")}
				{...sideProps}
				data-testid="access-invite-cancel"
				onClick={() => send("access.cancelInvite", { inviteId: invite.id })}
			/>
		</li>
	);
}

function InviteButton({
	testId,
	label,
	onClick,
}: {
	testId: string;
	label: string;
	onClick: () => void;
}) {
	return (
		<Button variant="outline" size="m" tabIndex={0} data-testid={testId} onClick={onClick}>
			{label}
		</Button>
	);
}

function PeoplePage({ state }: { state: AccessState }) {
	const t = useT();
	const now = useNow();
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const addServer = useAppStore((s) => s.desktopHosts?.addServer);
	const [invite, setInvite] = useState<InviteTarget | null>(null);
	const [rename, setRename] = useState<Rename | null>(null);
	const [confirm, setConfirm] = useState<Confirm | null>(null);
	const owner = state.people.find((person) => person.owner);
	const self = useAppStore(selectOwnPerson);
	const pending = state.pending.filter((join) => join.expiresAt > now);
	const invites = state.invites.filter((candidate) => candidate.expiresAt > now);
	const personById = (id: string) => state.people.find((person) => person.id === id);

	return (
		<>
			<SettingsPage
				testId="settings-people"
				title={t("settings.nav.people")}
				description={t("settings.people.pageDescription")}
			>
				{addServer ? (
					<SettingsGroup title={t("settings.people.addServer.title")}>
						<SettingsRow
							{...settingProps(t, SETTING.addServer)}
							sides={
								<InviteButton
									testId="settings-add-server"
									label={t("hostShell.add.open")}
									onClick={addServer}
								/>
							}
						/>
					</SettingsGroup>
				) : null}
				<SettingsGroup title={t("settings.people.inviteTitle")} testId="access-invite-group">
					<SettingsRow
						{...settingProps(t, SETTING.invitePerson)}
						sides={
							<InviteButton
								testId="access-invite-person"
								label={t("settings.people.invite.button")}
								onClick={() => setInvite({ kind: "person" })}
							/>
						}
					/>
					{self ? (
						<SettingsRow
							{...settingProps(t, SETTING.addDevice)}
							sides={
								<InviteButton
									testId="access-add-device"
									label={t("settings.people.addDevice.button")}
									onClick={() => setInvite({ kind: "device", person: self })}
								/>
							}
						/>
					) : null}
				</SettingsGroup>
				{pending.length > 0 ? (
					<SettingsGroup
						title={t("settings.people.pendingTitle")}
						description={t(
							pending.some((join) => join.code)
								? "settings.people.pendingDescription"
								: "settings.people.pendingTailnetDescription",
						)}
						testId="access-pending-group"
					>
						<SettingsList
							focusList="access:pending"
							label={t("settings.people.pendingTitle")}
							rowIds={pending.map((join) => join.id)}
						>
							{pending.map((join) => (
								<PendingRow
									key={join.id}
									join={join}
									onApproveOwner={() =>
										setConfirm({ kind: "approveOwner", joinId: join.id, name: join.personName })
									}
								/>
							))}
						</SettingsList>
					</SettingsGroup>
				) : null}
				<SettingsGroup title={t("settings.people.peopleTitle")} testId="access-people-group">
					<SettingsList
						focusList="access:people"
						label={t("settings.people.peopleTitle")}
						rowIds={state.people.map((person) => person.id)}
						settingId={SETTING.people.id}
						testId="access-people"
						onRemove={(id) => {
							const person = personById(id);
							if (person && !person.owner) setConfirm({ kind: "remove", person });
						}}
					>
						{state.people.map((person) => (
							<PersonRow
								key={person.id}
								person={person}
								onRename={() => setRename({ kind: "person", id: person.id, name: person.name })}
								onRemove={() => setConfirm({ kind: "remove", person })}
								onConfirmRole={(role) => {
									const target = { personId: person.id, name: person.name };
									setConfirm(
										role === "owner"
											? { kind: "makeOwner", ...target }
											: { kind: "hostRole", ...target, role },
									);
								}}
							/>
						))}
					</SettingsList>
				</SettingsGroup>
				<SettingsGroup title={t("settings.people.devicesTitle")} testId="access-devices-group">
					{state.people.map((person) => (
						<div key={person.id} className="flex flex-col">
							<SettingsSubheading title={person.name} />
							{person.devices.length === 0 ? (
								<p className="px-8 py-4 text-text-muted tr-text-metadata">
									{t("settings.people.noDevices")}
								</p>
							) : (
								<SettingsList
									focusList={`access:devices:${person.id}`}
									label={t("settings.people.devicesOf", { name: person.name })}
									rowIds={person.devices.map((device) => device.id)}
									testId="access-devices"
									onRemove={(id) => {
										const device = person.devices.find((candidate) => candidate.id === id);
										if (device) setConfirm({ kind: "revoke", device });
									}}
								>
									{person.devices.map((device) => (
										<DeviceRow
											key={device.id}
											device={device}
											now={now}
											onRename={() =>
												setRename({ kind: "device", id: device.id, name: device.name })
											}
											onRevoke={() => setConfirm({ kind: "revoke", device })}
										/>
									))}
								</SettingsList>
							)}
						</div>
					))}
				</SettingsGroup>
				{invites.length > 0 ? (
					<SettingsGroup title={t("settings.people.invitesTitle")} testId="access-invites-group">
						<SettingsList
							focusList="access:invites"
							label={t("settings.people.invitesTitle")}
							rowIds={invites.map((candidate) => candidate.id)}
						>
							{invites.map((candidate) => (
								<InviteRow key={candidate.id} invite={candidate} people={state.people} now={now} />
							))}
						</SettingsList>
					</SettingsGroup>
				) : null}
				{protocolVersion !== null && protocolVersion >= RELAY_PROTOCOL_VERSION ? (
					<RelaySettings relay={state.relay} protocolVersion={protocolVersion} />
				) : null}
				{protocolVersion !== null && protocolVersion >= TAILSCALE_PROTOCOL_VERSION ? (
					<TailscaleSettings
						settings={state.tailscale}
						ownerLogins={owner?.tailnetLogins ?? []}
						behindProxy={state.behindProxy === true}
					/>
				) : null}
				<SettingsGroup title={t("settings.people.securityTitle")}>
					<SettingsRow
						{...settingProps(t, SETTING.ownerToken)}
						sides={
							<Button
								variant="outline"
								size="m"
								tone="danger"
								tabIndex={0}
								data-testid="access-rotate-owner-token"
								onClick={() => setConfirm({ kind: "rotate" })}
							>
								{t("settings.people.ownerToken.rotate")}
							</Button>
						}
					/>
				</SettingsGroup>
			</SettingsPage>
			{invite ? (
				<InviteDialog
					target={invite}
					publicUrls={state.publicUrls}
					linkFingerprint={state.linkFingerprint}
					onClose={() => setInvite(null)}
				/>
			) : null}
			{rename ? <NameDialog rename={rename} onClose={() => setRename(null)} /> : null}
			<ConfirmDialog
				open={confirm !== null}
				onOpenChange={(open) => {
					if (!open) setConfirm(null);
				}}
				title={confirmTitle(t, confirm)}
				description={confirmDescription(t, confirm)}
				confirmLabel={confirmLabel(t, confirm)}
				destructive={
					confirm?.kind === "remove" || confirm?.kind === "revoke" || confirm?.kind === "rotate"
				}
				confirmTestId="access-confirm"
				onConfirm={() => {
					if (confirm?.kind === "remove")
						send("access.removePerson", { personId: confirm.person.id });
					else if (confirm?.kind === "revoke")
						send("access.revokeDevice", { deviceId: confirm.device.id });
					else if (confirm?.kind === "rotate") rotateOwnerToken();
					else if (confirm?.kind === "hostRole")
						send("access.setRole", { personId: confirm.personId, role: confirm.role });
					else if (confirm?.kind === "makeOwner")
						send("access.setRole", { personId: confirm.personId, role: "owner" });
					else if (confirm?.kind === "approveOwner")
						send("access.approveJoin", { joinId: confirm.joinId });
				}}
			/>
		</>
	);
}

/** Settings → People & devices: who may open this host, their devices, waiting joins and open invites. */
export function PeopleSettings() {
	const t = useT();
	const [attempt, setAttempt] = useState(0);
	const { state, failed } = useAccessState(attempt);
	if (state) return <PeoplePage state={state} />;
	return (
		<SettingsPage
			testId="settings-people"
			title={t("settings.nav.people")}
			description={t("settings.people.pageDescription")}
		>
			{failed ? (
				<SettingsLine rowId="people-load-failed" className="flex flex-col items-start gap-8 py-8">
					<p role="alert" className="text-text-muted tr-text-ui">
						{t("settings.people.loadFailed")}
					</p>
					<Button variant="outline" size="m" tabIndex={0} onClick={() => setAttempt((n) => n + 1)}>
						{t("common.retry")}
					</Button>
				</SettingsLine>
			) : (
				<SkeletonRows rows={3} />
			)}
		</SettingsPage>
	);
}
