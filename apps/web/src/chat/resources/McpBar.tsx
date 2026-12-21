import { RiInformationLine, RiPlugLine, RiSettings3Line } from "@remixicon/react";
import type { McpServerResourceSummary, McpServerState } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { Switch } from "@thinkrail/ui/switch";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import { type ReactElement, useRef, useState } from "react";
import {
	isMcpActiveState,
	mcpNeedsAction,
	mcpStateLabel,
	mcpStatusLabel,
	mcpToolCountLabel,
} from "@/lib";
import {
	McpListIcon,
	type McpRowAction,
	type McpUsage,
	mcpListLook,
	mcpOpenTarget,
	mcpResourceId,
	mcpRowActions,
	transportLabel,
	usageLabel,
	type WrapTrigger,
} from "./mcpRow";
import type {
	ResourceAction,
	ResourceActions,
	ResourceOpenIntent,
	ResourceOpenTarget,
} from "./resourceRow";

type Usage = Readonly<Record<string, McpUsage>> | undefined;

interface McpHandlers {
	authoritative: boolean;
	actions: ResourceActions;
	onOpenSettings: () => void;
	onSetEnabled: (name: string, enabled: boolean) => void;
	onReconnect: (name: string) => void;
}

export interface McpBarProps extends McpHandlers {
	servers: readonly McpServerResourceSummary[];
	usage: Usage;
	selectedId: string | null;
	onOpen: (target: ResourceOpenTarget, intent: ResourceOpenIntent) => void;
	wrapChip?: ((server: McpServerResourceSummary) => WrapTrigger) | undefined;
}

const ATTENTION_PHRASE: Partial<Record<McpServerState, MessageKey>> = {
	"needs-sign-in": "resources.mcp.bar.needsSignIn",
	failed: "resources.mcp.bar.failed",
	"pending-approval": "resources.mcp.bar.pendingApproval",
	"invalid-config": "resources.mcp.bar.invalidConfig",
};

function usageOf(usage: Usage, name: string): McpUsage | undefined {
	return usage && Object.hasOwn(usage, name) ? usage[name] : undefined;
}

function attentionFirst(servers: readonly McpServerResourceSummary[]) {
	return [
		...servers.filter((server) => mcpNeedsAction(server.state)),
		...servers.filter((server) => !mcpNeedsAction(server.state)),
	];
}

function primaryAction(server: McpServerResourceSummary): McpRowAction | undefined {
	return mcpRowActions(server).find((action) => action.id !== "enable" && action.id !== "disable");
}

function enabledInChat(server: McpServerResourceSummary): boolean | null {
	const offered = mcpRowActions(server).map((action) => action.id);
	if (offered.includes("disable")) return true;
	return offered.includes("enable") ? false : null;
}

function runPrimary(action: McpRowAction, server: McpServerResourceSummary, handlers: McpHandlers) {
	if (action.id === "reconnect") handlers.onReconnect(server.name);
	else handlers.onOpenSettings();
}

function controlDisabled(handlers: McpHandlers, action: ResourceAction | undefined): boolean {
	return !handlers.authoritative || !!action?.pending;
}

function attentionPhrase(t: Translator, attention: readonly McpServerResourceSummary[]) {
	const [first] = attention;
	if (!first) return null;
	const key = attention.every((server) => server.state === first.state)
		? ATTENTION_PHRASE[first.state]
		: undefined;
	return t(key ?? "resources.mcp.bar.attention", { count: attention.length });
}

function McpChip({
	server,
	usage,
	selected,
	handlers,
	onOpen,
	wrapTrigger,
}: {
	server: McpServerResourceSummary;
	usage: McpUsage | undefined;
	selected: boolean;
	handlers: McpHandlers;
	onOpen: (intent: ResourceOpenIntent) => void;
	wrapTrigger: WrapTrigger;
}) {
	const t = useT();
	const look = mcpListLook(server);
	const attention = look === "attention";
	const primary = attention ? primaryAction(server) : undefined;
	const calls = usage && usage.calls > 0 ? usage : undefined;
	const action = handlers.actions[mcpResourceId(server.name)];
	const wrap = (trigger: ReactElement) => (wrapTrigger ? wrapTrigger(trigger) : trigger);
	return (
		<span
			data-testid="resources-mcp-chip"
			data-name={server.name}
			data-state={server.state}
			data-selected={selected || undefined}
			data-focus-row={mcpResourceId(server.name)}
			className={cn(
				"inline-flex h-20 min-w-0 max-w-full items-stretch rounded-sm border tr-text-metadata",
				attention
					? "border-feedback-warning-muted text-feedback-warning"
					: "border-border-default text-text-muted",
				selected && "bg-control-bg-selected",
			)}
		>
			{wrap(
				<button
					type="button"
					tabIndex={0}
					data-testid="resources-mcp-chip-open"
					data-focus-row-primary
					aria-label={t("resources.row.accessibleName", {
						name: server.name,
						activity: calls && !attention ? usageLabel(t, calls) : transportLabel(t, server),
						state: mcpStatusLabel(t, server.state, server.toolCount),
					})}
					onClick={(event) => {
						if (event.detail <= 1) onOpen("preview");
					}}
					onDoubleClick={() => onOpen("keep")}
					className={cn(
						"flex min-w-0 items-center gap-4 px-6 hover:bg-control-bg-hovered focus-visible:focus-ring-inset",
						primary ? "rounded-l-sm" : "rounded-sm",
					)}
				>
					<McpListIcon look={look} />
					<span className="min-w-0 truncate">{server.name}</span>
					{calls && !attention ? (
						<span className="shrink-0 text-text-subtle tabular-nums">
							{t("resources.card.calls", { count: calls.calls })}
						</span>
					) : null}
				</button>,
			)}
			{primary ? (
				<button
					type="button"
					tabIndex={0}
					data-testid="resources-mcp-chip-action"
					data-action={primary.id}
					aria-label={t("resources.mcp.bar.actionLabel", {
						action: t(primary.label),
						name: server.name,
					})}
					disabled={controlDisabled(handlers, action)}
					onClick={() => runPrimary(primary, server, handlers)}
					className="flex shrink-0 items-center rounded-r-sm border-feedback-warning-muted border-l px-6 hover:bg-control-bg-hovered focus-visible:focus-ring-inset disabled:text-control-disabled-text"
				>
					{t(primary.label)}
				</button>
			) : null}
		</span>
	);
}

function serverStatus(
	t: Translator,
	server: McpServerResourceSummary,
	usage: McpUsage | undefined,
) {
	if (server.state !== "connected") return mcpStateLabel(t, server.state);
	const tools =
		server.toolCount === undefined
			? mcpStateLabel(t, server.state)
			: mcpToolCountLabel(t, server.toolCount);
	return usage && usage.calls > 0
		? `${tools} · ${t("resources.card.calls", { count: usage.calls })}`
		: tools;
}

function McpServerRow({
	server,
	usage,
	handlers,
	onOpen,
}: {
	server: McpServerResourceSummary;
	usage: McpUsage | undefined;
	handlers: McpHandlers;
	onOpen: () => void;
}) {
	const t = useT();
	const look = mcpListLook(server);
	const primary = primaryAction(server);
	const enabled = enabledInChat(server);
	const action = handlers.actions[mcpResourceId(server.name)];
	const disabled = controlDisabled(handlers, action);
	const useLabel = t("resources.mcp.use", { name: server.name });
	return (
		<li
			data-testid="resources-mcp-popover-row"
			data-name={server.name}
			data-state={server.state}
			data-focus-row={mcpResourceId(server.name)}
			className="col-span-full grid min-h-panel-row grid-cols-subgrid items-center px-8 hover:bg-control-bg-hovered"
		>
			<McpListIcon look={look} row />
			<button
				type="button"
				tabIndex={0}
				data-testid="resources-mcp-popover-open"
				data-focus-row-primary
				onClick={onOpen}
				className="min-w-0 truncate rounded-sm text-left text-text-default tr-text-ui focus-visible:focus-ring"
			>
				{server.name}
			</button>
			<span
				data-testid="resources-mcp-popover-state"
				className={cn(
					"min-w-0 truncate tr-text-metadata",
					look === "attention" ? "text-feedback-warning" : "text-text-subtle",
				)}
			>
				{serverStatus(t, server, usage)}
			</span>
			<span className="flex justify-end">
				{primary ? (
					<Button
						variant="outline"
						size="s"
						tabIndex={0}
						data-testid="resources-mcp-action"
						data-action={primary.id}
						aria-label={t("resources.mcp.bar.actionLabel", {
							action: t(primary.label),
							name: server.name,
						})}
						disabled={disabled}
						onClick={() => runPrimary(primary, server, handlers)}
					>
						{t(primary.label)}
					</Button>
				) : null}
			</span>
			<span className="flex justify-end">
				{enabled === null ? null : (
					<IconTooltip label={useLabel} wrapTrigger={disabled}>
						<Switch
							checked={enabled}
							label={useLabel}
							testId="resources-mcp-use"
							tabIndex={0}
							disabled={disabled}
							onCheckedChange={(next) => handlers.onSetEnabled(server.name, next)}
						/>
					</IconTooltip>
				)}
			</span>
			{action?.error ? (
				<p
					role="alert"
					className="col-[2/-1] break-words pb-4 text-feedback-error tr-text-metadata"
				>
					{action.error}
				</p>
			) : null}
		</li>
	);
}

export function McpServerList({
	servers,
	usage,
	onOpen,
	...handlers
}: McpHandlers & {
	servers: readonly McpServerResourceSummary[];
	usage: Usage;
	onOpen: (server: McpServerResourceSummary) => void;
}) {
	const t = useT();
	const switchable = servers.some((server) => enabledInChat(server) !== null);
	return (
		<>
			<div className="flex h-panel-row shrink-0 items-center gap-4 border-border-muted border-b px-8">
				<RiPlugLine aria-hidden className="size-14 shrink-0 text-text-muted" />
				<span className="shrink-0 text-text-default tr-text-emphasis">
					{t("resources.mcp.title")}
				</span>
				<span className="min-w-0 flex-1 truncate text-text-subtle tr-text-metadata">
					· {t("resources.mcp.popover.scope")}
				</span>
				<Button
					variant="ghost"
					size="s"
					tabIndex={0}
					data-testid="resources-mcp-popover-settings"
					onClick={handlers.onOpenSettings}
				>
					{t("resources.mcp.settings")}
				</Button>
			</div>
			<ul
				data-focus-list="resources:mcp-servers"
				className="grid min-h-0 grid-cols-[auto_fit-content(40%)_minmax(0,1fr)_auto_auto] gap-x-8 overflow-y-auto py-4"
			>
				{attentionFirst(servers).map((server) => (
					<McpServerRow
						key={server.name}
						server={server}
						usage={usageOf(usage, server.name)}
						handlers={handlers}
						onOpen={() => onOpen(server)}
					/>
				))}
			</ul>
			{switchable ? (
				<p className="flex shrink-0 items-center gap-8 border-border-muted border-t px-8 py-4 text-text-subtle tr-text-metadata">
					<RiInformationLine aria-hidden className="size-14 shrink-0" />
					{t("resources.mcp.disableHint")}
				</p>
			) : null}
		</>
	);
}

export function McpBar({ servers, usage, selectedId, onOpen, wrapChip, ...handlers }: McpBarProps) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const leaving = useRef(false);
	const attention = servers.filter((server) => mcpNeedsAction(server.state));
	const called = servers.filter(
		(server) => !mcpNeedsAction(server.state) && (usageOf(usage, server.name)?.calls ?? 0) > 0,
	);
	const selected = servers.find((server) => mcpResourceId(server.name) === selectedId);
	const chips = [...attention, ...called];
	if (selected && !chips.includes(selected)) chips.push(selected);
	const unused = servers.length - chips.length;
	const connected = servers.filter((server) => isMcpActiveState(server.state)).length;
	const used = servers.filter((server) => (usageOf(usage, server.name)?.calls ?? 0) > 0).length;
	const warning = attentionPhrase(t, attention);
	const openFromList = (server: McpServerResourceSummary) => {
		leaving.current = true;
		setOpen(false);
		onOpen(mcpOpenTarget(server), "preview");
	};
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<div
				data-testid="resources-mcp-bar"
				className="flex shrink-0 flex-col gap-4 border-border-muted border-t px-panel-inset py-4"
			>
				<div className="flex h-panel-row min-w-0 items-center gap-4">
					<PopoverTrigger asChild>
						<button
							type="button"
							tabIndex={0}
							data-testid="resources-mcp-trigger"
							data-focus-fallback="resources:mcp"
							className="flex h-panel-row min-w-0 flex-1 items-center gap-4 rounded-sm px-8 text-left text-text-muted hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
						>
							<RiPlugLine aria-hidden className="size-14 shrink-0" />
							<span className="shrink-0 tr-text-emphasis">{t("resources.mcp.bar.title")}</span>
							<span
								data-testid="resources-mcp-summary"
								className="min-w-0 truncate text-text-subtle tr-text-metadata"
							>
								{connected > 0 || !warning
									? `· ${t("resources.mcp.bar.connected", { count: connected })}`
									: null}
								{warning ? (
									<>
										{connected > 0 ? " · " : "· "}
										<span data-testid="resources-mcp-warning" className="text-feedback-warning">
											{warning}
										</span>
									</>
								) : used > 0 ? (
									` · ${t("resources.mcp.bar.used", { count: used })}`
								) : null}
							</span>
						</button>
					</PopoverTrigger>
					<IconButton
						variant="ghost"
						size="s"
						icon={RiSettings3Line}
						label={t("resources.mcp.bar.settings")}
						tabIndex={0}
						data-testid="resources-mcp-settings"
						onClick={handlers.onOpenSettings}
					/>
				</div>
				{attention.length > 0 || selected ? (
					<div
						data-testid="resources-mcp-chips"
						data-focus-list="resources:mcp"
						className="flex min-w-0 flex-wrap gap-4 px-8"
					>
						{chips.map((server) => (
							<McpChip
								key={server.name}
								server={server}
								usage={usageOf(usage, server.name)}
								selected={server === selected}
								handlers={handlers}
								onOpen={(intent) => onOpen(mcpOpenTarget(server), intent)}
								wrapTrigger={wrapChip?.(server)}
							/>
						))}
						{unused > 0 ? (
							<button
								type="button"
								tabIndex={0}
								data-testid="resources-mcp-unused"
								onClick={() => setOpen(true)}
								className="inline-flex h-20 items-center rounded-sm border border-border-default px-6 text-text-subtle tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
							>
								{t("resources.card.unused", { count: unused })}
							</button>
						) : null}
					</div>
				) : null}
			</div>
			<PopoverContent
				side="top"
				align="start"
				data-testid="resources-mcp-popover"
				aria-label={t("resources.mcp.title")}
				onCloseAutoFocus={(event) => {
					if (leaving.current) event.preventDefault();
					leaving.current = false;
				}}
				className="flex w-384 flex-col p-0"
			>
				<McpServerList servers={servers} usage={usage} onOpen={openFromList} {...handlers} />
			</PopoverContent>
		</Popover>
	);
}
