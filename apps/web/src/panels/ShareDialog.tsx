import { RiShareLine } from "@remixicon/react";
import {
	type AccessInviteCreated,
	type AccessPerson,
	type AccessRole,
	type AccessScope,
	chatRoute,
	normalizeAccessName,
	type PendingJoin,
	SHARE_EXPIRY_MINUTES,
	SHARE_PROTOCOL_VERSION,
	SHARE_ROLES,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { t as translate, useT } from "@thinkrail/locales/react";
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
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { inviteLink, linkOrigin } from "@/access";
import type { ChatHeaderItem } from "@/chat/ChatHeader";
import { useNow } from "@/components/useNow";
import {
	selectHostAdmin,
	selectLiveGrants,
	selectWaitingJoins,
	selectWorkspaceById,
	toast,
	useAppStore,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import { joinAccessText } from "./accessText";
import { type CreatedLink, expiryText, LinkView, ROLE_COPY, RoleChoice } from "./InviteDialog";

interface ChatTarget {
	readonly projectId: string;
	readonly workspaceId: string;
	readonly sessionId: string;
}

const SHARE_HINTS: Partial<Record<AccessRole, MessageKey>> = {
	viewer: "share.roles.viewerHint",
	prompter: "share.roles.prompterHint",
};
const EXPIRY_LABEL: Record<string, MessageKey> = {
	"60": "settings.people.inviteDialog.expiry1h",
	"1440": "settings.people.inviteDialog.expiry1d",
	"10080": "settings.people.inviteDialog.expiry7d",
	never: "share.expiryNever",
};
const SCOPE_LABEL: Record<AccessScope["kind"] | "host", MessageKey> = {
	session: "share.scope.session",
	workspace: "share.scope.workspace",
	project: "share.scope.project",
	host: "share.scope.host",
};
const LINK_TTL_MAX_MINUTES = 7 * 24 * 60;

type ShareExpiry = (typeof SHARE_EXPIRY_MINUTES)[number];

const expiryKey = (minutes: ShareExpiry): string => (minutes === null ? "never" : String(minutes));

/** Whether a share's scope holds this chat: the chat itself, its workspace or its project. */
function coversChat(scope: AccessScope, target: ChatTarget): boolean {
	return (
		(scope.kind === "session" && scope.id === target.sessionId) ||
		(scope.kind === "workspace" && scope.id === target.workspaceId) ||
		(scope.kind === "project" && scope.id === target.projectId)
	);
}

interface Access {
	readonly key: string;
	readonly person: AccessPerson;
	readonly role: AccessRole;
	readonly scope: AccessScope | null;
	readonly expiresAt?: number;
}

/** Everyone who can open this chat now: people with a host role, and the live shares that hold it. */
function accessTo(people: readonly AccessPerson[], target: ChatTarget, now: number): Access[] {
	return people.flatMap((person) => [
		...(person.role ? [{ key: `${person.id}:host`, person, role: person.role, scope: null }] : []),
		...selectLiveGrants(person, now)
			.filter((grant) => coversChat(grant.scope, target))
			.map((grant) => ({
				key: `${person.id}:${grant.scope.kind}:${grant.scope.id}`,
				person,
				role: grant.role,
				scope: grant.scope,
				...(grant.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
			})),
	]);
}

function useAccessState() {
	const state = useAppStore((s) => s.accessState);
	const loaded = state !== null;
	useEffect(() => {
		if (loaded) return;
		void getTransport()
			.request("access.state", {})
			.then((next) => useAppStore.getState().installAccessState(next))
			.catch(() => {});
	}, [loaded]);
	return state;
}

function failed(err: unknown, key: MessageKey) {
	const message = translate(key);
	toast.error(errorText(err, message), message);
}

function PendingShare({
	join,
	people,
	now,
}: {
	join: PendingJoin;
	people: readonly AccessPerson[];
	now: number;
}) {
	const t = useT();
	const decide = (method: "access.approveJoin" | "access.denyJoin") =>
		getTransport()
			.request(method, { joinId: join.id })
			.catch((err: unknown) => failed(err, "settings.people.actionFailed"));
	return (
		<li
			data-testid="share-pending"
			data-code={join.code}
			className="flex items-center gap-8 rounded-sm border border-border-muted px-12 py-8"
		>
			<span className="min-w-0 flex-1 wrap-anywhere">
				<span className="block tr-text-ui text-text-default">{join.personName}</span>
				<span className="block tr-text-metadata text-text-muted">
					{joinAccessText(t, join, people, now)}
				</span>
			</span>
			<span className="tr-code-text text-text-default">{join.code}</span>
			<Button
				variant="soft-primary"
				size="m"
				tabIndex={0}
				data-testid="share-approve"
				onClick={() => void decide("access.approveJoin")}
			>
				{t("settings.people.approve")}
			</Button>
			<Button
				variant="outline"
				size="m"
				tabIndex={0}
				data-testid="share-deny"
				onClick={() => void decide("access.denyJoin")}
			>
				{t("settings.people.deny")}
			</Button>
		</li>
	);
}

function AccessRow({ access, now }: { access: Access; now: number }) {
	const t = useT();
	const [revoking, setRevoking] = useState(false);
	const role = t(ROLE_COPY[access.role].label);
	const scope = t(SCOPE_LABEL[access.scope?.kind ?? "host"]);
	const revoke = (scope: AccessScope) => {
		setRevoking(true);
		getTransport()
			.request("access.revokeGrant", { personId: access.person.id, scope })
			.catch((err: unknown) => {
				setRevoking(false);
				failed(err, "share.revokeFailed");
			});
	};
	return (
		<li
			data-testid="share-person"
			data-name={access.person.name}
			data-role={access.role}
			className="flex items-center gap-8 py-2"
		>
			<span className="min-w-0 flex-1">
				<span className="block wrap-anywhere tr-text-ui text-text-default">
					{access.person.name}
				</span>
				<span className="block tr-text-metadata text-text-muted">
					{access.expiresAt === undefined
						? t("share.grantDetail", { role, scope })
						: t("share.grantExpires", { role, scope, time: expiryText(t, access.expiresAt, now) })}
				</span>
			</span>
			{access.scope ? (
				<Button
					variant="outline"
					tone="danger"
					size="m"
					tabIndex={0}
					loading={revoking}
					data-testid="share-revoke"
					onClick={() => {
						if (access.scope) revoke(access.scope);
					}}
				>
					{t("share.revoke")}
				</Button>
			) : null}
		</li>
	);
}

function ShareForm({
	target,
	onCreated,
}: {
	target: ChatTarget;
	onCreated: (created: CreatedLink & { inviteId: string }) => void;
}) {
	const t = useT();
	const accessState = useAppStore((s) => s.accessState);
	const [name, setName] = useState("");
	const [role, setRole] = useState<AccessRole>("prompter");
	const [expiry, setExpiry] = useState<ShareExpiry>(24 * 60);
	const [requireApproval, setRequireApproval] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const trimmed = name.trim();
	const inviteName = trimmed === "" ? null : normalizeAccessName(trimmed);
	const nameInvalid = trimmed !== "" && inviteName === null;

	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (busy || nameInvalid || !accessState) return;
		setBusy(true);
		setError(null);
		const { publicUrls, linkFingerprint } = accessState;
		getTransport()
			.request("access.invite", {
				role,
				requireApproval,
				ttlMinutes: Math.min(expiry ?? LINK_TTL_MAX_MINUTES, LINK_TTL_MAX_MINUTES),
				scope: { kind: "session", id: target.sessionId },
				...(expiry === null ? {} : { grantTtlMinutes: expiry }),
				...(inviteName ? { name: inviteName } : {}),
			})
			.then((invite: AccessInviteCreated) => {
				setBusy(false);
				onCreated({
					inviteId: invite.inviteId,
					link: inviteLink(linkOrigin(location.origin, publicUrls), invite.token, linkFingerprint, {
						...(inviteName ? { name: inviteName } : {}),
						route: chatRoute(target.projectId, target.workspaceId, target.sessionId),
					}),
					expiresAt: invite.expiresAt,
					name: inviteName,
				});
			})
			.catch((err: unknown) => {
				setBusy(false);
				setError(errorText(err, t("share.failed")));
			});
	};

	return (
		<form className="flex flex-col gap-12" onSubmit={submit}>
			<label className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">{t("share.name")}</span>
				<input
					data-testid="share-name"
					autoComplete="off"
					spellCheck={false}
					value={name}
					aria-invalid={nameInvalid}
					placeholder={t("settings.people.inviteDialog.namePlaceholder")}
					onChange={(event) => setName(event.target.value)}
					className={inputClass("l", "w-full min-w-0")}
				/>
			</label>
			<RoleChoice
				role={role}
				onChange={setRole}
				roles={SHARE_ROLES}
				legend="share.role"
				hints={SHARE_HINTS}
				testIdPrefix="share-role"
			/>
			<div className="flex flex-col gap-4">
				<span className="tr-title-compact text-text-default">{t("share.expiry")}</span>
				<div className="flex flex-wrap gap-4 self-start rounded-sm border border-border-muted p-2">
					{SHARE_EXPIRY_MINUTES.map((minutes) => (
						<ToggleSegment
							key={expiryKey(minutes)}
							testid={`share-expiry-${expiryKey(minutes)}`}
							label={t(EXPIRY_LABEL[expiryKey(minutes)] ?? "share.expiryNever")}
							active={expiry === minutes}
							onClick={() => setExpiry(minutes)}
						/>
					))}
				</div>
			</div>
			<div className="flex items-center gap-12">
				<span className="min-w-0 flex-1">
					<span className="block tr-title-compact text-text-default">{t("share.approveEach")}</span>
					<span className="block tr-text-metadata text-text-muted">
						{t("share.approveEachHint")}
					</span>
				</span>
				<Switch
					checked={requireApproval}
					onCheckedChange={setRequireApproval}
					label={t("share.approveEach")}
					testId="share-approval"
					tabIndex={0}
				/>
			</div>
			{error ? (
				<p role="alert" className="text-feedback-error tr-text-ui">
					{error}
				</p>
			) : null}
			<Button
				type="submit"
				tabIndex={0}
				data-testid="share-create"
				className="self-end"
				disabled={nameInvalid || !accessState}
				loading={busy}
			>
				{t("share.create")}
			</Button>
		</form>
	);
}

function ShareDialog({ target, onClose }: { target: ChatTarget; onClose: () => void }) {
	const t = useT();
	const accessState = useAccessState();
	const [created, setCreated] = useState<(CreatedLink & { inviteId: string }) | null>(null);
	const now = useNow();
	const people = accessState ? accessTo(accessState.people, target, now) : [];
	const waiting = selectWaitingJoins({ accessState }, now).filter(
		(join) => join.scope !== undefined && coversChat(join.scope, target),
	);

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent data-testid="share-dialog" size="lg" className="gap-12">
				<DialogHeader>
					<DialogTitle>{t("share.title")}</DialogTitle>
					<DialogDescription>{t("share.description")}</DialogDescription>
				</DialogHeader>
				{created ? (
					<div className="flex flex-col gap-8">
						<LinkView created={created} descriptionKey="share.linkDescription" onLeave={onClose} />
						<Button
							variant="outline"
							tabIndex={0}
							data-testid="share-another"
							className="self-start"
							onClick={() => setCreated(null)}
						>
							{t("share.newLink")}
						</Button>
					</div>
				) : (
					<ShareForm target={target} onCreated={setCreated} />
				)}
				{waiting.length > 0 ? (
					<section className="flex flex-col gap-4">
						<h3 className="tr-title-compact text-text-default">{t("share.pending")}</h3>
						<ul className="flex flex-col gap-4">
							{waiting.map((join) => (
								<PendingShare
									key={join.id}
									join={join}
									people={accessState?.people ?? []}
									now={now}
								/>
							))}
						</ul>
					</section>
				) : null}
				{people.length > 0 ? (
					<section className="flex flex-col gap-4">
						<h3 className="tr-title-compact text-text-default">{t("share.people")}</h3>
						<ul data-testid="share-people" className="flex flex-col gap-2">
							{people.map((access) => (
								<AccessRow key={access.key} access={access} now={now} />
							))}
						</ul>
					</section>
				) : null}
				<DialogFooter>
					<Button tabIndex={0} data-testid="share-done" onClick={onClose}>
						{t("common.done")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The chat header's Share: for a host admin, a menu row opening a link that lets one more person into this chat only. */
export function useShareChat(
	workspaceId: string,
	sessionId: string,
): { readonly item: ChatHeaderItem | null; readonly dialog: ReactNode } {
	const t = useT();
	const [open, setOpen] = useState(false);
	const available = useAppStore(
		(s) => (s.protocolVersion ?? 0) >= SHARE_PROTOCOL_VERSION && selectHostAdmin(s),
	);
	const projectId = useAppStore((s) => selectWorkspaceById(s, workspaceId)?.projectId ?? null);
	if (!available || projectId === null) return { item: null, dialog: null };
	return {
		item: {
			id: "share",
			testId: "share-chat",
			label: t("share.button"),
			icon: RiShareLine,
			onSelect: () => setOpen(true),
		},
		dialog: open ? (
			<ShareDialog target={{ projectId, workspaceId, sessionId }} onClose={() => setOpen(false)} />
		) : null,
	};
}
