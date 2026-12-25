import { RiAddLine, RiAlertLine } from "@remixicon/react";
import type {
	NativeHostShellBridge,
	ShellHost,
	ShellHostStatus,
	ShellUpdateOutcome,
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
import { cn } from "@thinkrail/ui/utils";
import { type ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import { QuietScrollArea } from "../components/QuietScrollArea";
import { AddServerDialog, KeepRunningDialog } from "./AddServerDialog";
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

const UPDATING_KEY = {
	title: "hostShell.card.updatingTitle",
	description: "hostShell.card.updatingDescription",
} satisfies { title: MessageKey; description: MessageKey };

const OUTCOME_KEY = {
	failed: "hostShell.update.failed",
	unavailable: "hostShell.update.unavailable",
	restart: "hostShell.update.restart",
	"restart-port": "hostShell.update.restartPort",
} satisfies Record<ShellUpdateOutcome, MessageKey>;

/** What a person runs on a host that installed the release but cannot start it by itself. */
const RESTART_COMMAND: Partial<Record<ShellUpdateOutcome, string>> = {
	restart: "thinkrail serve",
	"restart-port": 'sudo setcap cap_net_bind_service=+ep "/path/to/thinkrail"',
};

const PORT_REPAIR = {
	findStarted: 'readlink -f "$(command -v thinkrail)"',
	findService: "systemctl --user cat thinkrail",
	restartService: "systemctl --user restart thinkrail",
} as const;

type MountedHost = ShellHost & { surfaceUrl: string; surfaceOrigin: string };

const isMountable = (host: ShellHost): host is MountedHost =>
	host.surfaceUrl !== undefined && host.surfaceOrigin !== undefined && !STOPPED.has(host.status);

function Command({ testId, children }: { testId?: string; children: string }) {
	return (
		<code
			data-testid={testId}
			className="select-text rounded-md border border-border-muted bg-container-content-bg px-12 py-8 tr-code-text break-words text-text-default"
		>
			{children}
		</code>
	);
}

/** The host cannot say how it was started, so both ways are told apart by the person (see the SPEC). */
function PortRestartSteps() {
	const t = useT();
	return (
		<>
			<div data-testid="host-restart-by-hand" className="flex flex-col gap-8">
				<h2 className="tr-title-compact text-text-default">{t("hostShell.update.byHandTitle")}</h2>
				<p className="tr-text-ui text-text-muted">{t("hostShell.update.byHandProgram")}</p>
				<Command>{PORT_REPAIR.findStarted}</Command>
				<p className="tr-text-ui text-text-muted">{t("hostShell.update.byHandRestart")}</p>
			</div>
			<div data-testid="host-restart-service" className="flex flex-col gap-8">
				<h2 className="tr-title-compact text-text-default">{t("hostShell.update.serviceTitle")}</h2>
				<p className="tr-text-ui text-text-muted">{t("hostShell.update.serviceProgram")}</p>
				<Command>{PORT_REPAIR.findService}</Command>
				<p className="tr-text-ui text-text-muted">{t("hostShell.update.serviceRestart")}</p>
				<Command>{PORT_REPAIR.restartService}</Command>
			</div>
		</>
	);
}

export function StatusCard({
	host,
	onUpdate,
}: {
	host: ShellHost;
	onUpdate: (host: ShellHost) => void;
}) {
	const t = useT();
	if (host.status === "connected") return null;
	const updating = host.updating === true;
	const mismatch = host.mismatch;
	const outcome = host.updateOutcome;
	const command = outcome ? RESTART_COMMAND[outcome] : undefined;
	const copy = updating && !command ? UPDATING_KEY : CARD_KEY[host.status];
	return (
		<div
			data-testid="host-status-card"
			data-status={host.status}
			className="absolute inset-0 flex overflow-y-auto bg-container-workspace-bg p-16"
		>
			<section className="m-auto flex w-full max-w-[28rem] flex-col gap-12 rounded-lg border border-border-muted bg-container-elevated-bg p-24">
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
				{outcome ? (
					<p
						role="alert"
						data-testid="host-update-outcome"
						data-outcome={outcome}
						className={cn("tr-text-ui", command ? "text-text-default" : "text-feedback-error")}
					>
						{t(OUTCOME_KEY[outcome], { version: mismatch?.client.version ?? "" })}
					</p>
				) : null}
				{command ? <Command testId="host-restart-command">{command}</Command> : null}
				{outcome === "restart-port" ? <PortRestartSteps /> : null}
				{mismatch?.update === "host" && !updating && !command ? (
					<p className="tr-text-ui text-text-muted">{t("hostShell.update.interrupts")}</p>
				) : null}
				{mismatch ? (
					<Button
						data-testid="host-card-update"
						className="self-start"
						loading={updating}
						onClick={() => onUpdate(host)}
					>
						{t(
							command
								? "hostShell.update.recheck"
								: mismatch.update === "host"
									? "hostShell.update.host"
									: "hostShell.update.client",
						)}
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

/** A surface with its preload, read once: a later one would make the open page anew. A frame needs none. */
function HostSurface({
	bridge,
	host,
	...frame
}: {
	bridge: NativeHostShellBridge;
	host: MountedHost;
} & Pick<ComponentProps<typeof SurfaceFrame>, "visible" | "onMessage" | "onHandle">) {
	const [preload, setPreload] = useState<string | null | undefined>(() =>
		hasNativeWebviews() ? undefined : null,
	);
	const askedRef = useRef(false);
	useEffect(() => {
		if (preload !== undefined || askedRef.current) return;
		askedRef.current = true;
		bridge
			.surfacePreload(host.hostId)
			.then(setPreload)
			.catch(() => {
				askedRef.current = false;
			});
	}, [bridge, host, preload]);
	return preload === undefined ? null : (
		<SurfaceFrame host={host} url={host.surfaceUrl} preload={preload} {...frame} />
	);
}

const NO_HOSTS: readonly ShellHost[] = [];

/** The desktop's trusted shell: one surface per host, and every host in one tree once there is a second (see the SPEC). */
export function HostShell({ bridge }: { bridge: NativeHostShellBridge }) {
	const t = useT();
	const state = useShellState(bridge);
	const views = useHostViews();
	const [adding, setAdding] = useState(false);
	const [keepRunning, setKeepRunning] = useState<string | null>(null);
	const [removing, setRemoving] = useState<ShellHost | null>(null);
	const handlesRef = useRef(new Map<string, SurfaceHandle>());
	const hosts = state?.hosts ?? NO_HOSTS;
	const column = hosts.length > 1;
	const onHandle = useCallback((hostId: string, handle: SurfaceHandle | null) => {
		if (handle) handlesRef.current.set(hostId, handle);
		else handlesRef.current.delete(hostId);
	}, []);
	const localHostId = hosts.find((host) => host.kind === "local")?.hostId;
	const tellHosts = useCallback(
		(hostId: string) =>
			handlesRef.current
				.get(hostId)
				?.send({ type: "hosts", column, addServer: hostId === localHostId }),
		[column, localHostId],
	);
	useEffect(() => {
		for (const hostId of handlesRef.current.keys()) tellHosts(hostId);
	}, [tellHosts]);
	const onMessage = useCallback(
		(hostId: string, message: SurfaceMessage) => {
			if (message.type === "add-server") {
				if (hostId === localHostId) setAdding(true);
				return;
			}
			recordSurfaceMessage(hostId, message);
			tellHosts(hostId);
		},
		[localHostId, tellHosts],
	);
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
	const active = hosts.find((host) => host.hostId === state?.activeHostId) ?? hosts[0];
	const covered = adding || keepRunning !== null || removing !== null;
	const shownHostId = !covered && active?.status === "connected" ? active.hostId : null;
	useEffect(() => {
		bridge.surfaceShown(shownHostId);
	}, [bridge, shownHostId]);
	if (!state) return null;
	return (
		<div data-testid="host-shell" className="flex h-dvh w-full min-w-0 bg-container-workspace-bg">
			{column ? (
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
			) : null}
			<main data-testid="host-surfaces" className="relative min-w-0 flex-1">
				{hosts.filter(isMountable).map((host) => (
					<HostSurface
						key={host.surfaceUrl}
						bridge={bridge}
						host={host}
						visible={host.hostId === shownHostId}
						onMessage={onMessage}
						onHandle={onHandle}
					/>
				))}
				{active ? <StatusCard host={active} onUpdate={update} /> : null}
			</main>
			{adding ? (
				<AddServerDialog
					bridge={bridge}
					adding={state.adding}
					onKeepRunning={setKeepRunning}
					onClose={() => setAdding(false)}
				/>
			) : null}
			{keepRunning ? (
				<KeepRunningDialog command={keepRunning} onClose={() => setKeepRunning(null)} />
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
