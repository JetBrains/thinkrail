import { RiAddLine, RiAlertLine } from "@remixicon/react";
import type {
	NativeHostShellBridge,
	ShellHost,
	ShellHostStatus,
	SurfaceMessage,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { QuietScrollArea } from "../components/QuietScrollArea";
import { AddServerDialog } from "./AddServerDialog";
import { useShellState } from "./bridge";
import { HostTree } from "./HostTree";
import { hasNativeWebviews, SurfaceFrame, type SurfaceHandle } from "./SurfaceFrame";
import { recordSurfaceMessage, useHostViews } from "./views";

/** A surface is mounted while its host can serve it; these statuses never will until something changes. */
const STOPPED: ReadonlySet<ShellHostStatus> = new Set([
	"needs-update",
	"revoked",
	"identity-changed",
]);

const CARD_KEY = {
	connecting: {
		title: "hostShell.card.connectingTitle",
		description: "hostShell.card.connectingDescription",
	},
	unreachable: {
		title: "hostShell.card.unreachableTitle",
		description: "hostShell.card.unreachableDescription",
	},
	"needs-update": {
		title: "hostShell.card.needsUpdateTitle",
		description: "hostShell.card.needsUpdateDescription",
	},
	revoked: {
		title: "hostShell.card.revokedTitle",
		description: "hostShell.card.revokedDescription",
	},
	"identity-changed": {
		title: "hostShell.card.identityChangedTitle",
		description: "hostShell.card.identityChangedDescription",
	},
} satisfies Record<
	Exclude<ShellHostStatus, "connected">,
	{ title: MessageKey; description: MessageKey }
>;

type MountedHost = ShellHost & { surfaceUrl: string; surfaceOrigin: string };

const isMountable = (host: ShellHost): host is MountedHost =>
	host.surfaceUrl !== undefined && host.surfaceOrigin !== undefined && !STOPPED.has(host.status);

function StatusCard({ host, onUpdate }: { host: ShellHost; onUpdate: (host: ShellHost) => void }) {
	const t = useT();
	if (host.status === "connected") return null;
	const copy = CARD_KEY[host.status];
	const mismatch = host.mismatch;
	return (
		<div
			data-testid="host-status-card"
			data-status={host.status}
			className="absolute inset-0 flex items-center justify-center bg-container-workspace-bg p-16"
		>
			<section className="flex w-full max-w-[28rem] flex-col gap-12 rounded-lg border border-border-muted bg-container-elevated-bg p-24">
				<span className="text-feedback-warning">
					<RiAlertLine className="size-24" />
				</span>
				<h1 className="tr-title-dialog text-text-default">{t(copy.title, { name: host.name })}</h1>
				<p className="tr-text-ui text-text-muted">
					{t(copy.description, { address: host.address })}
				</p>
				{mismatch ? (
					<p data-testid="host-mismatch" className="tr-text-ui text-text-muted">
						{t("hostShell.card.versions", {
							host: mismatch.host?.version ?? t("hostShell.card.unknownVersion"),
							client: mismatch.client.version,
						})}
					</p>
				) : null}
				{host.updateFailed ? (
					<p role="alert" className="tr-text-ui text-feedback-error">
						{t("hostShell.update.failed")}
					</p>
				) : null}
				{mismatch ? (
					<Button
						data-testid="host-card-update"
						className="self-start"
						loading={host.updating === true}
						onClick={() => onUpdate(host)}
					>
						{t(mismatch.update === "host" ? "hostShell.update.host" : "hostShell.update.client")}
					</Button>
				) : null}
			</section>
		</div>
	);
}

function RemoveDialog({
	host,
	onConfirm,
	onClose,
}: {
	host: ShellHost;
	onConfirm: () => void;
	onClose: () => void;
}) {
	const t = useT();
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent data-testid="remove-host-dialog" className="gap-12">
				<DialogHeader>
					<DialogTitle>{t("hostShell.remove.title", { name: host.name })}</DialogTitle>
					<DialogDescription>{t("hostShell.remove.description")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="destructive" data-testid="remove-host-confirm" onClick={onConfirm}>
						{t("hostShell.remove.confirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Each surface URL's preload, read once: a later one would make the open page anew. A frame needs none. */
function useSurfacePreloads(
	bridge: NativeHostShellBridge,
	hosts: readonly MountedHost[],
): ReadonlyMap<string, string | null> {
	const [native] = useState(hasNativeWebviews);
	const [preloads, setPreloads] = useState<ReadonlyMap<string, string | null>>(new Map());
	const requestedRef = useRef(new Set<string>());
	useEffect(() => {
		if (!native) return;
		const requested = requestedRef.current;
		for (const { hostId, surfaceUrl } of hosts) {
			if (requested.has(surfaceUrl)) continue;
			requested.add(surfaceUrl);
			bridge
				.surfacePreload(hostId)
				.then((preload) => setPreloads((known) => new Map(known).set(surfaceUrl, preload)))
				.catch(() => requested.delete(surfaceUrl));
		}
	}, [bridge, hosts, native]);
	return native ? preloads : new Map(hosts.map(({ surfaceUrl }) => [surfaceUrl, null]));
}

/** The desktop's trusted shell: every host in one tree and one surface per host (see the SPEC). */
export function HostShell({ bridge }: { bridge: NativeHostShellBridge }) {
	const t = useT();
	const state = useShellState(bridge);
	const views = useHostViews();
	const [adding, setAdding] = useState(false);
	const [removing, setRemoving] = useState<ShellHost | null>(null);
	const handlesRef = useRef(new Map<string, SurfaceHandle>());
	const hosts = state?.hosts ?? [];
	const mountable = hosts.filter(isMountable);
	const preloads = useSurfacePreloads(bridge, mountable);
	const onHandle = useCallback((hostId: string, handle: SurfaceHandle | null) => {
		if (handle) handlesRef.current.set(hostId, handle);
		else handlesRef.current.delete(hostId);
	}, []);
	const onMessage = useCallback((hostId: string, message: SurfaceMessage) => {
		recordSurfaceMessage(hostId, message);
	}, []);
	const select = useCallback(
		(hostId: string) => void bridge.select(hostId).catch(() => {}),
		[bridge],
	);
	const open = useCallback(
		(hostId: string, route: string) => {
			select(hostId);
			handlesRef.current.get(hostId)?.send({ type: "navigate", route });
		},
		[select],
	);
	const update = useCallback(
		(host: ShellHost) => void bridge.update(host.hostId).catch(() => {}),
		[bridge],
	);
	if (!state) return null;
	const active = hosts.find((host) => host.hostId === state.activeHostId) ?? hosts[0];
	const covered = adding || removing !== null;
	return (
		<div data-testid="host-shell" className="flex h-dvh w-full min-w-0 bg-container-workspace-bg">
			<aside className="flex w-[17rem] shrink-0 flex-col border-r border-border-muted bg-container-sidebar-bg">
				<header
					data-testid="host-shell-header"
					className="window-drag flex h-topbar-row shrink-0 items-center gap-8 pr-16 pl-16"
				>
					<span aria-hidden className="w-window-chrome-inset-left shrink-0" />
					<span className="min-w-0 truncate tr-title-compact text-text-muted">
						{t("hostShell.title")}
					</span>
				</header>
				<QuietScrollArea className="min-h-0 flex-1" viewportClassName="px-8 pb-8">
					<HostTree
						hosts={hosts}
						activeHostId={active?.hostId ?? ""}
						views={views}
						onSelect={select}
						onOpen={open}
						onUpdate={update}
						onRemove={setRemoving}
					/>
				</QuietScrollArea>
				<footer className="shrink-0 border-t border-border-muted p-8">
					<Button
						variant="ghost"
						iconLeft={RiAddLine}
						data-testid="add-server"
						className="w-full"
						onClick={() => setAdding(true)}
					>
						{t("hostShell.add.open")}
					</Button>
				</footer>
			</aside>
			<main data-testid="host-surfaces" className="relative min-w-0 flex-1">
				{mountable.map((host) => {
					const preload = preloads.get(host.surfaceUrl);
					if (preload === undefined) return null;
					return (
						<SurfaceFrame
							key={host.hostId}
							host={host}
							url={host.surfaceUrl}
							preload={preload}
							visible={!covered && host.hostId === active?.hostId && host.status === "connected"}
							onMessage={onMessage}
							onHandle={onHandle}
						/>
					);
				})}
				{active ? <StatusCard host={active} onUpdate={update} /> : null}
			</main>
			{adding ? (
				<AddServerDialog bridge={bridge} adding={state.adding} onClose={() => setAdding(false)} />
			) : null}
			{removing ? (
				<RemoveDialog
					host={removing}
					onClose={() => setRemoving(null)}
					onConfirm={() => {
						void bridge.remove(removing.hostId).catch(() => {});
						setRemoving(null);
					}}
				/>
			) : null}
		</div>
	);
}
