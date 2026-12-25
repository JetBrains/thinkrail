import { RiSendPlaneLine, RiSmartphoneLine } from "@remixicon/react";
import {
	ACCESS_PROTOCOL_VERSION,
	type AccessPerson,
	chatRoute,
	type PendingJoin,
	PUSH_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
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
import { type ReactNode, useEffect, useState } from "react";
import { inviteLink, linkOrigin } from "@/access";
import type { ChatHeaderItem } from "@/chat/ChatHeader";
import { useNow } from "@/components/useNow";
import { relativeTime } from "@/lib";
import { ownPushEndpoint } from "@/notifications";
import {
	selectHostAdmin,
	selectOwnPerson,
	selectWaitingJoins,
	selectWorkspaceById,
	toast,
	useAppStore,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import { type CreatedLink, LinkView } from "./InviteDialog";

interface ChatTarget {
	readonly projectId: string;
	readonly workspaceId: string;
	readonly sessionId: string;
}

type Sent =
	| { readonly kind: "sent"; readonly count: number }
	| { readonly kind: "failed"; readonly message: string };

function useOwnPerson(): AccessPerson | null {
	const person = useAppStore(selectOwnPerson);
	const loaded = useAppStore((s) => s.accessState !== null);
	useEffect(() => {
		if (loaded) return;
		void getTransport()
			.request("access.state", {})
			.then((state) => useAppStore.getState().installAccessState(state))
			.catch(() => {});
	}, [loaded]);
	return person;
}

/** The host publishes the invite before it answers, so one missing from the state was used or cancelled. */
function cancelUnusedInvite(inviteId: string): void {
	const state = useAppStore.getState().accessState;
	if (state && !state.invites.some((invite) => invite.id === inviteId)) return;
	void getTransport()
		.request("access.cancelInvite", { inviteId })
		.catch(() => {});
}

function decide(method: "access.approveJoin" | "access.denyJoin", joinId: string, failed: string) {
	getTransport()
		.request(method, { joinId })
		.catch((err: unknown) => toast.error(errorText(err, failed), failed));
}

function PendingDevice({ join }: { join: PendingJoin }) {
	const t = useT();
	const failed = t("settings.people.actionFailed");
	return (
		<li
			data-testid="remote-control-pending"
			data-code={join.code}
			className="flex items-center gap-8 rounded-sm border border-border-muted px-12 py-8"
		>
			<span className="min-w-0 flex-1 wrap-anywhere tr-text-ui text-text-default">
				{join.deviceName}
			</span>
			<span className="tr-code-text text-text-default">{join.code}</span>
			<Button
				variant="soft-primary"
				size="m"
				tabIndex={0}
				data-testid="remote-control-approve"
				onClick={() => decide("access.approveJoin", join.id, failed)}
			>
				{t("settings.people.approve")}
			</Button>
			<Button
				variant="outline"
				size="m"
				tabIndex={0}
				data-testid="remote-control-deny"
				onClick={() => decide("access.denyJoin", join.id, failed)}
			>
				{t("settings.people.deny")}
			</Button>
		</li>
	);
}

function OwnDevices({ person }: { person: AccessPerson }) {
	const t = useT();
	const now = useNow();
	return (
		<section className="flex flex-col gap-4">
			<h3 className="tr-title-compact text-text-default">{t("remoteControl.devices")}</h3>
			{person.devices.length === 0 ? (
				<p className="tr-text-metadata text-text-muted">{t("remoteControl.noDevices")}</p>
			) : (
				<ul className="flex flex-col gap-2">
					{person.devices.map((device) => {
						const added = relativeTime(t, device.createdAt, now);
						return (
							<li
								key={device.id}
								data-testid="remote-control-device"
								data-name={device.name}
								className="flex items-center gap-8 py-2"
							>
								<RiSmartphoneLine aria-hidden className="size-16 shrink-0 text-text-muted" />
								<span className="min-w-0 flex-1 wrap-anywhere tr-text-ui text-text-default">
									{device.name}
								</span>
								<span className="shrink-0 tr-text-metadata text-text-muted">
									{device.lastSeenAt === undefined
										? t("settings.people.deviceNeverSeen", { added })
										: t("settings.people.deviceDetail", {
												added,
												seen: relativeTime(t, device.lastSeenAt, now),
											})}
								</span>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

function RemoteControlDialog({ target, onClose }: { target: ChatTarget; onClose: () => void }) {
	const t = useT();
	const person = useOwnPerson();
	const personId = person?.id ?? null;
	const accessState = useAppStore((s) => s.accessState);
	const now = useNow();
	const canPush = useAppStore((s) => (s.protocolVersion ?? 0) >= PUSH_PROTOCOL_VERSION);
	const [created, setCreated] = useState<CreatedLink | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [sending, setSending] = useState(false);
	const [sent, setSent] = useState<Sent | null>(null);
	const { projectId, workspaceId, sessionId } = target;

	useEffect(() => {
		if (personId === null) return;
		let ended = false;
		let inviteId: string | null = null;
		getTransport()
			.request("access.invite", { role: "owner", forPersonId: personId, requireApproval: true })
			.then((invite) => {
				if (ended) {
					cancelUnusedInvite(invite.inviteId);
					return;
				}
				inviteId = invite.inviteId;
				const state = useAppStore.getState().accessState;
				if (!state) return;
				setCreated({
					link: inviteLink(
						linkOrigin(location.origin, state.publicUrls),
						invite.token,
						state.linkFingerprint,
						{ forPerson: true, route: chatRoute(projectId, workspaceId, sessionId) },
					),
					expiresAt: invite.expiresAt,
					name: null,
				});
			})
			.catch((err: unknown) => {
				if (!ended) setFailed(errorText(err, translate("remoteControl.failed")));
			});
		return () => {
			ended = true;
			if (inviteId !== null) cancelUnusedInvite(inviteId);
		};
	}, [personId, projectId, workspaceId, sessionId]);

	const openOnDevices = () => {
		setSending(true);
		setSent(null);
		ownPushEndpoint()
			.catch(() => null)
			.then((endpoint) =>
				getTransport().request("push.openChat", {
					workspaceId,
					sessionId,
					...(endpoint ? { endpoint } : {}),
				}),
			)
			.then(({ sent: count }) => setSent({ kind: "sent", count }))
			.catch((err: unknown) =>
				setSent({
					kind: "failed",
					message: errorText(err, translate("remoteControl.sendFailed")),
				}),
			)
			.finally(() => setSending(false));
	};

	const waiting = selectWaitingJoins({ accessState }, now).filter(
		(join) => personId !== null && join.forPersonId === personId,
	);

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent data-testid="remote-control-dialog" size="md" className="gap-12">
				<DialogHeader>
					<DialogTitle>{t("remoteControl.title")}</DialogTitle>
					<DialogDescription>{t("remoteControl.description")}</DialogDescription>
				</DialogHeader>
				{failed ? (
					<p role="alert" className="text-feedback-error tr-text-ui">
						{failed}
					</p>
				) : created ? (
					<LinkView
						created={created}
						descriptionKey="remoteControl.linkDescription"
						onLeave={onClose}
					/>
				) : null}
				{waiting.length > 0 ? (
					<section className="flex flex-col gap-4">
						<h3 className="tr-title-compact text-text-default">{t("remoteControl.pending")}</h3>
						<ul className="flex flex-col gap-4">
							{waiting.map((join) => (
								<PendingDevice key={join.id} join={join} />
							))}
						</ul>
					</section>
				) : null}
				{person ? <OwnDevices person={person} /> : null}
				{sent ? (
					<p
						data-testid="remote-control-sent"
						role={sent.kind === "failed" ? "alert" : "status"}
						className={
							sent.kind === "failed"
								? "text-feedback-error tr-text-ui"
								: "tr-text-ui text-text-muted"
						}
					>
						{sent.kind === "failed"
							? sent.message
							: sent.count > 0
								? t("remoteControl.sent", { count: sent.count })
								: t("remoteControl.noneSubscribed")}
					</p>
				) : null}
				<DialogFooter>
					{canPush ? (
						<Button
							variant="outline"
							tabIndex={0}
							iconLeft={RiSendPlaneLine}
							loading={sending}
							data-testid="remote-control-open-on-devices"
							onClick={openOnDevices}
						>
							{t("remoteControl.openOnDevices")}
						</Button>
					) : null}
					<Button tabIndex={0} data-testid="remote-control-done" onClick={onClose}>
						{t("common.done")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The chat header's Remote control: for a host admin, a menu row opening a link that adds one of their devices and opens this chat. */
export function useRemoteControl(
	workspaceId: string,
	sessionId: string,
): { readonly item: ChatHeaderItem | null; readonly dialog: ReactNode } {
	const t = useT();
	const [open, setOpen] = useState(false);
	const available = useAppStore(
		(s) => (s.protocolVersion ?? 0) >= ACCESS_PROTOCOL_VERSION && selectHostAdmin(s),
	);
	const projectId = useAppStore((s) => selectWorkspaceById(s, workspaceId)?.projectId ?? null);
	if (!available || projectId === null) return { item: null, dialog: null };
	return {
		item: {
			id: "remote-control",
			testId: "remote-control",
			label: t("remoteControl.button"),
			icon: RiSmartphoneLine,
			onSelect: () => setOpen(true),
		},
		dialog: open ? (
			<RemoteControlDialog
				target={{ projectId, workspaceId, sessionId }}
				onClose={() => setOpen(false)}
			/>
		) : null,
	};
}
