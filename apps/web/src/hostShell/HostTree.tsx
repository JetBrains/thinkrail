import {
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiCircleFill,
	RiCloudLine,
	RiComputerLine,
	RiDeleteBinLine,
	RiDownloadLine,
	RiFolderFill,
	RiFolderLine,
	RiGitBranchLine,
	RiTerminalBoxLine,
} from "@remixicon/react";
import type {
	ShellHost,
	ShellHostStatus,
	SurfaceAttention,
	SurfaceProjectOverview,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { AttentionDot } from "../components/AttentionDot";
import { RunningIcon } from "../components/RunningIcon";
import type { HostView } from "./views";

export const STATUS_LABEL = {
	connecting: "hostShell.status.connecting",
	connected: "hostShell.status.connected",
	unreachable: "hostShell.status.unreachable",
	"needs-update": "hostShell.status.needsUpdate",
	revoked: "hostShell.status.revoked",
	"identity-changed": "hostShell.status.identityChanged",
} satisfies Record<ShellHostStatus, MessageKey>;

const STATUS_DOT: Record<ShellHostStatus, string> = {
	connecting: "text-feedback-warning",
	connected: "text-feedback-success",
	unreachable: "text-feedback-error",
	"needs-update": "text-feedback-warning",
	revoked: "text-feedback-error",
	"identity-changed": "text-feedback-error",
};

const ROW =
	"flex w-full min-w-0 items-center gap-4 rounded-sm py-4 text-left tr-text-ui hover:bg-control-bg-hovered focus-visible:focus-ring-inset";

function Marker({ attention }: { attention: SurfaceAttention }) {
	if (attention === "attention") return <AttentionDot />;
	if (attention === "running") return <RunningIcon className="size-12 shrink-0" />;
	return null;
}

function hostIcon(host: ShellHost) {
	if (host.kind === "local") return RiComputerLine;
	return host.kind === "ssh" ? RiTerminalBoxLine : RiCloudLine;
}

function ProjectRows({
	host,
	project,
	active,
	activeWorkspaceId,
	onOpen,
}: {
	host: ShellHost;
	project: SurfaceProjectOverview;
	active: boolean;
	activeWorkspaceId: string | undefined;
	onOpen: (hostId: string, route: string) => void;
}) {
	const projectRoute = `#/v1/projects/${encodeURIComponent(project.id)}`;
	const Chevron = active ? RiArrowDownSLine : RiArrowRightSLine;
	const Folder = active ? RiFolderFill : RiFolderLine;
	return (
		<li>
			<button
				type="button"
				tabIndex={0}
				data-testid="host-project"
				data-project-id={project.id}
				data-active={active || undefined}
				aria-current={active || undefined}
				aria-expanded={active}
				className={cn(ROW, "px-8", active ? "text-text-default" : "text-text-muted")}
				onClick={() => onOpen(host.hostId, projectRoute)}
			>
				<Chevron aria-hidden className="size-16 shrink-0" />
				<Folder aria-hidden className="size-14 shrink-0" />
				<span className="min-w-0 flex-1 truncate">{project.name}</span>
				{active ? null : <Marker attention={project.attention} />}
			</button>
			{active && project.workspaces.length > 0 ? (
				<ul className="flex flex-col">
					{project.workspaces.map((workspace) => {
						const selected = workspace.id === activeWorkspaceId;
						return (
							<li key={workspace.id}>
								<button
									type="button"
									tabIndex={0}
									data-testid="host-workspace"
									data-workspace-id={workspace.id}
									data-active={selected || undefined}
									aria-current={selected || undefined}
									className={cn(
										ROW,
										"pr-8 pl-24",
										selected ? "bg-control-bg-selected text-text-default" : "text-text-muted",
									)}
									onClick={() =>
										onOpen(
											host.hostId,
											`${projectRoute}/workspaces/${encodeURIComponent(workspace.id)}`,
										)
									}
								>
									<RiGitBranchLine aria-hidden className="size-14 shrink-0" />
									<span className="min-w-0 flex-1 truncate">{workspace.name}</span>
									<Marker attention={workspace.attention} />
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
		</li>
	);
}

function HostSection({
	host,
	active,
	view,
	onSelect,
	onOpen,
	onUpdate,
	onRemove,
}: {
	host: ShellHost;
	active: boolean;
	view: HostView | undefined;
	onSelect: (hostId: string) => void;
	onOpen: (hostId: string, route: string) => void;
	onUpdate: (host: ShellHost) => void;
	onRemove: (host: ShellHost) => void;
}) {
	const t = useT();
	const Icon = hostIcon(host);
	const name = host.kind === "local" ? t("hostShell.localHost") : host.name;
	const overview = host.status === "connected" ? view?.overview : undefined;
	return (
		<section
			data-testid="host-section"
			data-host-id={host.hostId}
			data-status={host.status}
			data-active={active || undefined}
			aria-label={name}
			className="flex flex-col gap-2"
		>
			<div className="group flex items-center gap-4 pr-4">
				<button
					type="button"
					tabIndex={0}
					data-testid="host-select"
					aria-current={active || undefined}
					className={cn(ROW, "px-8", active ? "text-text-default" : "text-text-muted")}
					onClick={() => onSelect(host.hostId)}
				>
					<RiCircleFill
						aria-hidden
						className={cn("size-8 shrink-0 fill-current", STATUS_DOT[host.status])}
					/>
					<Icon aria-hidden className="size-14 shrink-0" />
					<span className="min-w-0 flex-1 truncate tr-title-compact">{name}</span>
					{host.status === "connected" ? null : (
						<span data-testid="host-status" className="shrink-0 tr-text-metadata text-text-muted">
							{t(STATUS_LABEL[host.status])}
						</span>
					)}
				</button>
				{host.status === "needs-update" ? (
					<IconButton
						variant="ghost"
						size="s"
						icon={RiDownloadLine}
						label={t("hostShell.update.action")}
						data-testid="host-update"
						disabled={host.updating === true}
						onClick={() => onUpdate(host)}
					/>
				) : null}
				{host.kind === "local" ? null : (
					<IconButton
						variant="ghost"
						size="s"
						icon={RiDeleteBinLine}
						label={t("hostShell.remove.action")}
						data-testid="host-remove"
						className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
						onClick={() => onRemove(host)}
					/>
				)}
			</div>
			{overview && overview.projects.length > 0 ? (
				<ul className="flex flex-col">
					{overview.projects.map((project) => (
						<ProjectRows
							key={project.id}
							host={host}
							project={project}
							active={active && project.id === overview.activeProjectId}
							activeWorkspaceId={active ? overview.activeWorkspaceId : undefined}
							onOpen={onOpen}
						/>
					))}
				</ul>
			) : null}
		</section>
	);
}

/** Every host and the projects its surface reported, with attention, across hosts. */
export function HostTree({
	hosts,
	activeHostId,
	views,
	onSelect,
	onOpen,
	onUpdate,
	onRemove,
}: {
	hosts: readonly ShellHost[];
	activeHostId: string;
	views: ReadonlyMap<string, HostView>;
	onSelect: (hostId: string) => void;
	onOpen: (hostId: string, route: string) => void;
	onUpdate: (host: ShellHost) => void;
	onRemove: (host: ShellHost) => void;
}) {
	const t = useT();
	return (
		<nav data-testid="host-tree" aria-label={t("hostShell.title")} className="flex flex-col gap-12">
			{hosts.map((host) => (
				<HostSection
					key={host.hostId}
					host={host}
					active={host.hostId === activeHostId}
					view={views.get(host.hostId)}
					onSelect={onSelect}
					onOpen={onOpen}
					onUpdate={onUpdate}
					onRemove={onRemove}
				/>
			))}
		</nav>
	);
}
