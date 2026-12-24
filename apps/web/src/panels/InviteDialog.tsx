import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import {
	ACCESS_ROLES,
	type AccessInviteCreated,
	type AccessPerson,
	type AccessRole,
	normalizeAccessName,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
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
import { Switch } from "@thinkrail/ui/switch";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import QRCode from "qrcode";
import { type FormEvent, useEffect, useId, useState } from "react";
import { inviteLink, linkOrigin } from "@/access";
import { isLoopbackHost } from "@/auth";
import { useNow } from "@/components/useNow";
import { copyText } from "@/lib";
import { SettingsNotice } from "@/settingsKit";
import { SettingsSection, useAppStore } from "@/store";
import { errorText, getTransport } from "@/transport";
import { ConfirmDialog } from "./ConfirmDialog";
import { SETTING } from "./settingsCatalog";

/** Each role's name and the one line saying plainly what it lets the invitee do. */
export const ROLE_COPY: { readonly [R in AccessRole]: { label: MessageKey; hint: MessageKey } } = {
	viewer: { label: "settings.people.roles.viewer", hint: "settings.people.roles.viewerHint" },
	prompter: { label: "settings.people.roles.prompter", hint: "settings.people.roles.prompterHint" },
	full: { label: "settings.people.roles.full", hint: "settings.people.roles.fullHint" },
	owner: { label: "settings.people.roles.owner", hint: "settings.people.roles.ownerHint" },
};

const EXPIRIES: readonly { minutes: number; label: MessageKey }[] = [
	{ minutes: 10, label: "settings.people.inviteDialog.expiry10m" },
	{ minutes: 60, label: "settings.people.inviteDialog.expiry1h" },
	{ minutes: 24 * 60, label: "settings.people.inviteDialog.expiry1d" },
	{ minutes: 7 * 24 * 60, label: "settings.people.inviteDialog.expiry7d" },
];

const DEFAULT_EXPIRY_MINUTES = 24 * 60;

/** Who the link is for: a new person, or another device of an existing one (the owner's own, say). */
export type InviteTarget =
	| { readonly kind: "person" }
	| { readonly kind: "device"; readonly person: AccessPerson };

export interface CreatedLink {
	readonly link: string;
	readonly expiresAt: number;
	readonly name: string | null;
}

/** When a link or invite stops working: a time today, else a date and time. */
export function expiryText(t: Translator, expiresAt: number, now: number): string {
	const sameDay = new Date(expiresAt).toDateString() === new Date(now).toDateString();
	return new Intl.DateTimeFormat(
		localeOf(t),
		sameDay ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" },
	).format(expiresAt);
}

/** Picks one of `roles`, each with its name and the line saying what it lets the person do. */
export function RoleChoice({
	role,
	onChange,
	roles = ACCESS_ROLES,
	legend = "settings.people.inviteDialog.role",
	hints,
	testIdPrefix = "invite-role",
}: {
	role: AccessRole;
	onChange: (role: AccessRole) => void;
	roles?: readonly AccessRole[];
	legend?: MessageKey;
	hints?: Partial<Record<AccessRole, MessageKey>>;
	testIdPrefix?: string;
}) {
	const t = useT();
	const name = useId();
	return (
		<fieldset className="flex flex-col gap-4">
			<legend className="pb-4 tr-title-compact text-text-default">{t(legend)}</legend>
			{roles.map((candidate) => (
				<label
					key={candidate}
					className="flex cursor-pointer items-start gap-8 rounded-sm border border-border-muted px-12 py-8 transition-colors hover:bg-control-bg-hovered has-checked:border-primary-muted has-checked:bg-primary-subtle"
				>
					<input
						type="radio"
						name={name}
						value={candidate}
						checked={candidate === role}
						data-testid={`${testIdPrefix}-${candidate}`}
						onChange={() => onChange(candidate)}
						className="mt-4 shrink-0 focus-visible:focus-ring"
					/>
					<span className="flex flex-col gap-2">
						<span className="tr-title-compact text-text-default">
							{t(ROLE_COPY[candidate].label)}
						</span>
						<span className="tr-text-metadata text-text-muted">
							{t(hints?.[candidate] ?? ROLE_COPY[candidate].hint)}
						</span>
					</span>
				</label>
			))}
		</fieldset>
	);
}

function LinkQr({ link }: { link: string }) {
	const t = useT();
	const [qr, setQr] = useState<string | null>(null);
	useEffect(() => {
		let cancelled = false;
		QRCode.toString(link, { type: "svg" })
			.then((svg) => {
				if (!cancelled) setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [link]);
	return qr ? (
		<img
			src={qr}
			alt={t("settings.people.inviteDialog.qr")}
			data-testid="invite-qr"
			className="size-[12rem] self-center rounded-md"
		/>
	) : null;
}

function LinkNotice({ kind, onLeave }: { kind: "localOnly" | "plainHttp"; onLeave: () => void }) {
	const t = useT();
	return (
		<SettingsNotice
			variant="warning"
			testId={kind === "localOnly" ? "invite-local-only" : "invite-plain-http"}
			action={
				<Button
					variant="outline"
					size="m"
					tabIndex={0}
					data-testid="invite-local-settings"
					onClick={() => {
						onLeave();
						useAppStore.getState().openSettings(SettingsSection.People, SETTING.relayLink.id);
					}}
				>
					{t("settings.people.inviteDialog.localOnlyAction")}
				</Button>
			}
		>
			{t(
				kind === "localOnly"
					? "settings.people.inviteDialog.localOnly"
					: "settings.people.inviteDialog.plainHttp",
			)}
		</SettingsNotice>
	);
}

function linkNoticeOf(link: string): "localOnly" | "plainHttp" | null {
	const { hostname, protocol } = new URL(link);
	if (isLoopbackHost(hostname)) return "localOnly";
	return protocol === "http:" ? "plainHttp" : null;
}

/** An invite link with Copy and its QR code, or why no other device can open it; `descriptionKey` (with its `{{time}}`) words it, by default for a person invited. */
export function LinkView({
	created,
	descriptionKey,
	onLeave,
}: {
	created: CreatedLink;
	descriptionKey?: MessageKey;
	/** Closes the dialog around the link before Settings opens. */
	onLeave: () => void;
}) {
	const t = useT();
	const now = useNow();
	const [copied, setCopied] = useState(false);
	const notice = linkNoticeOf(created.link);
	const copy = () => {
		void copyText(created.link).then(setCopied);
	};
	return (
		<div className="flex flex-col gap-12">
			<p className="tr-text-ui text-text-muted">
				{descriptionKey
					? t(descriptionKey, { time: expiryText(t, created.expiresAt, now) })
					: created.name
						? t("settings.people.inviteDialog.linkDescriptionNamed", {
								time: expiryText(t, created.expiresAt, now),
								name: created.name,
							})
						: t("settings.people.inviteDialog.linkDescription", {
								time: expiryText(t, created.expiresAt, now),
							})}
			</p>
			<div className="flex gap-8">
				<input
					readOnly
					data-testid="invite-link"
					value={created.link}
					aria-label={t("settings.people.inviteDialog.linkLabel")}
					onFocus={(event) => event.currentTarget.select()}
					className={inputClass("l", "w-full min-w-0 tr-code-text")}
				/>
				<Button
					variant="outline"
					size="l"
					tabIndex={0}
					iconLeft={copied ? RiCheckLine : RiFileCopyLine}
					data-testid="invite-copy"
					onClick={copy}
				>
					{copied ? t("common.copied") : t("settings.people.inviteDialog.copy")}
				</Button>
			</div>
			{notice ? <LinkNotice kind={notice} onLeave={onLeave} /> : <LinkQr link={created.link} />}
		</div>
	);
}

export function InviteDialog({
	target,
	publicUrls,
	linkFingerprint,
	onClose,
}: {
	target: InviteTarget;
	publicUrls: readonly string[];
	linkFingerprint: string;
	onClose: () => void;
}) {
	const t = useT();
	const forDevice = target.kind === "device";
	const [name, setName] = useState("");
	const [role, setRole] = useState<AccessRole>("viewer");
	const [requireApproval, setRequireApproval] = useState(true);
	const [ttlMinutes, setTtlMinutes] = useState(DEFAULT_EXPIRY_MINUTES);
	const [confirmingOwner, setConfirmingOwner] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [created, setCreated] = useState<CreatedLink | null>(null);
	const trimmed = name.trim();
	const inviteName = trimmed === "" ? null : normalizeAccessName(trimmed);
	const nameInvalid = trimmed !== "" && inviteName === null;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (busy || nameInvalid) return;
		if (role === "owner" && !forDevice) setConfirmingOwner(true);
		else create();
	};

	const create = () => {
		setBusy(true);
		setError(null);
		const params = forDevice
			? { role: "owner" as const, forPersonId: target.person.id, requireApproval, ttlMinutes }
			: { role, requireApproval, ttlMinutes, ...(inviteName ? { name: inviteName } : {}) };
		getTransport()
			.request("access.invite", params)
			.then((invite: AccessInviteCreated) => {
				setBusy(false);
				setCreated({
					link: inviteLink(linkOrigin(location.origin, publicUrls), invite.token, linkFingerprint, {
						...(inviteName && !forDevice ? { name: inviteName } : {}),
						forPerson: forDevice,
					}),
					expiresAt: invite.expiresAt,
					name: forDevice ? null : inviteName,
				});
			})
			.catch((err: unknown) => {
				setBusy(false);
				setError(errorText(err, t("settings.people.inviteDialog.failed")));
			});
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent data-testid="invite-dialog" size="md" className="gap-12">
				<DialogHeader>
					<DialogTitle>
						{created
							? t("settings.people.inviteDialog.linkTitle")
							: t(
									forDevice
										? "settings.people.inviteDialog.deviceTitle"
										: "settings.people.inviteDialog.title",
								)}
					</DialogTitle>
					{created ? null : (
						<DialogDescription>
							{t(
								forDevice
									? "settings.people.inviteDialog.deviceDescription"
									: "settings.people.inviteDialog.description",
							)}
						</DialogDescription>
					)}
				</DialogHeader>
				{created ? (
					<>
						<LinkView created={created} onLeave={onClose} />
						<DialogFooter>
							<Button tabIndex={0} data-testid="invite-done" onClick={onClose}>
								{t("common.done")}
							</Button>
						</DialogFooter>
					</>
				) : (
					<form className="flex flex-col gap-12" onSubmit={submit}>
						{forDevice ? null : (
							<>
								<label className="flex flex-col gap-4">
									<span className="tr-title-compact text-text-default">
										{t("settings.people.inviteDialog.name")}
									</span>
									<input
										data-testid="invite-name"
										autoComplete="off"
										spellCheck={false}
										value={name}
										aria-invalid={nameInvalid}
										placeholder={t("settings.people.inviteDialog.namePlaceholder")}
										onChange={(event) => setName(event.target.value)}
										className={inputClass("l", "w-full min-w-0")}
									/>
								</label>
								<RoleChoice role={role} onChange={setRole} />
								<p data-testid="invite-scope" className="tr-text-metadata text-text-muted">
									{t("settings.people.inviteDialog.scope")}
								</p>
							</>
						)}
						<div className="flex items-center gap-12">
							<span className="min-w-0 flex-1">
								<span className="block tr-title-compact text-text-default">
									{t("settings.people.inviteDialog.approval")}
								</span>
								<span className="block tr-text-metadata text-text-muted">
									{t("settings.people.inviteDialog.approvalHint")}
								</span>
							</span>
							<Switch
								checked={requireApproval}
								onCheckedChange={setRequireApproval}
								label={t("settings.people.inviteDialog.approval")}
								testId="invite-approval"
								tabIndex={0}
							/>
						</div>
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
										active={ttlMinutes === expiry.minutes}
										onClick={() => setTtlMinutes(expiry.minutes)}
									/>
								))}
							</div>
						</div>
						{error ? (
							<p role="alert" className="text-feedback-error tr-text-ui">
								{error}
							</p>
						) : null}
						<DialogFooter>
							<Button variant="outline" tabIndex={0} disabled={busy} onClick={onClose}>
								{t("common.cancel")}
							</Button>
							<Button
								type="submit"
								tabIndex={0}
								data-testid="invite-create"
								disabled={nameInvalid}
								loading={busy}
							>
								{t("settings.people.inviteDialog.create")}
							</Button>
						</DialogFooter>
					</form>
				)}
				<ConfirmDialog
					open={confirmingOwner}
					onOpenChange={setConfirmingOwner}
					title={t("settings.people.inviteDialog.ownerTitle")}
					description={t("settings.people.makeOwnerDescription")}
					confirmLabel={t("settings.people.inviteDialog.create")}
					confirmTestId="invite-owner-confirm"
					onConfirm={create}
				/>
			</DialogContent>
		</Dialog>
	);
}
