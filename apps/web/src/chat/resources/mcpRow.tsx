import { RiErrorWarningLine, RiIndeterminateCircleLine, RiPlugLine } from "@remixicon/react";
import type { McpServerResourceSummary } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { type ReactElement, type ReactNode, useId } from "react";
import {
	isMcpActiveState,
	type McpStateTone,
	mcpNeedsAction,
	mcpStateTone,
	mcpStatusLabel,
	relativeTime,
} from "@/lib";
import {
	LIST_ROW,
	type ResourceActions,
	type ResourceOpenIntent,
	type ResourceOpenTarget,
} from "./resourceRow";

type McpRowActionId = "disable" | "enable" | "reconnect" | "settings";

export type McpRowAction = { id: McpRowActionId; label: MessageKey };

const DISABLE = { id: "disable", label: "resources.mcp.disable" } as const satisfies McpRowAction;

export function mcpRowActions(server: McpServerResourceSummary): McpRowAction[] {
	const actions = stateActions(server.state);
	return server.registered ? actions.filter((action) => action.id !== DISABLE.id) : actions;
}

function stateActions(state: McpServerResourceSummary["state"]): McpRowAction[] {
	switch (state) {
		case "disabled-in-chat":
			return [{ id: "enable", label: "resources.mcp.enable" }];
		case "needs-sign-in":
			return [{ id: "settings", label: "resources.mcp.signIn" }, DISABLE];
		case "failed":
		case "disconnected":
			return [{ id: "reconnect", label: "resources.mcp.reconnect" }, DISABLE];
		case "pending-approval":
			return [{ id: "settings", label: "resources.mcp.review" }];
		case "invalid-config":
			return [{ id: "settings", label: "common.edit" }];
		case "connected":
		case "starting":
		case "unknown":
			return [DISABLE];
		default:
			return [];
	}
}

const STATE_TEXT: Record<McpStateTone, string> = {
	success: "text-feedback-success",
	working: "text-primary",
	warning: "text-feedback-warning",
	error: "text-feedback-error",
	info: "text-feedback-info",
	neutral: "text-text-subtle",
};

const STATE_DOT: Record<McpStateTone, string> = {
	success: "bg-feedback-success",
	working: "bg-primary motion-safe:animate-working",
	warning: "bg-feedback-warning",
	error: "bg-feedback-error",
	info: "bg-feedback-info",
	neutral: "bg-text-subtle",
};

export function mcpResourceId(name: string): string {
	return `mcp:${name}`;
}

export function mcpOpenTarget(server: McpServerResourceSummary): ResourceOpenTarget {
	return { resource: "mcp", resourceId: server.name, name: server.name };
}

function McpGlyph({ server }: { server: McpServerResourceSummary }) {
	return (
		<span className="relative inline-flex size-16 shrink-0 items-center justify-center">
			<RiPlugLine className="size-14 text-text-muted" />
			<span
				aria-hidden
				className={cn(
					"-right-2 -bottom-2 absolute size-6 rounded-full ring-2 ring-container-elevated-bg",
					STATE_DOT[mcpStateTone(server.state, server.toolCount)],
				)}
			/>
		</span>
	);
}

export type McpListLook = "attention" | "active" | "idle";

export function mcpListLook(server: McpServerResourceSummary): McpListLook {
	if (mcpNeedsAction(server.state)) return "attention";
	return isMcpActiveState(server.state) ? "active" : "idle";
}

export function McpListIcon({ look, row = false }: { look: McpListLook; row?: boolean }) {
	const box = row ? "size-14" : "size-12";
	return (
		<span aria-hidden className={cn("flex shrink-0 items-center justify-center", box)}>
			{look === "attention" ? (
				<RiErrorWarningLine className={cn(box, "text-feedback-warning")} />
			) : look === "active" ? (
				<span className="size-6 rounded-full bg-text-muted" />
			) : (
				<RiIndeterminateCircleLine className={cn(box, "text-text-subtle")} />
			)}
		</span>
	);
}

function McpStateText({ server }: { server: McpServerResourceSummary }) {
	const t = useT();
	return (
		<span
			data-testid="resource-mcp-state"
			className={cn(
				"whitespace-nowrap tr-text-metadata",
				STATE_TEXT[mcpStateTone(server.state, server.toolCount)],
			)}
		>
			{mcpStatusLabel(t, server.state, server.toolCount)}
		</span>
	);
}

export function transportLabel(t: Translator, server: McpServerResourceSummary): string {
	return server.transport === "http" ? t("mcp.transport.http") : t("resources.mcp.stdioOnHost");
}

export type WrapTrigger = ((trigger: ReactElement) => ReactNode) | undefined;

export interface McpUsage {
	calls: number;
	failed: number;
	lastAt: number;
}

export function usageLabel(t: Translator, usage: McpUsage): string {
	const calls = t("resources.card.calls", { count: usage.calls });
	return usage.failed > 0
		? `${calls} · ${t("resources.card.failed", { count: usage.failed })}`
		: calls;
}

export function McpCardRow({
	server,
	usage,
	now,
	onOpen,
	wrapTrigger,
}: {
	server: McpServerResourceSummary;
	usage: McpUsage | undefined;
	now: number;
	onOpen: (intent: ResourceOpenIntent) => void;
	wrapTrigger?: WrapTrigger;
}) {
	const t = useT();
	const state = mcpStatusLabel(t, server.state, server.toolCount);
	const look = mcpListLook(server);
	const calls = mcpNeedsAction(server.state) || !usage ? null : usageLabel(t, usage);
	const wrap = (trigger: ReactElement) => (wrapTrigger ? wrapTrigger(trigger) : trigger);
	return (
		<li
			data-testid="resource-mcp"
			data-name={server.name}
			data-state={server.state}
			data-resource-id={mcpResourceId(server.name)}
			className={cn(
				LIST_ROW,
				"h-panel-row min-w-0 items-center rounded-sm hover:bg-control-bg-hovered",
			)}
		>
			{wrap(
				<button
					type="button"
					data-testid="resource-inspect"
					aria-label={t("resources.row.accessibleName", {
						name: server.name,
						activity: calls ?? state,
						state,
					})}
					onClick={(event) => {
						if (event.detail <= 1) onOpen("preview");
					}}
					onDoubleClick={() => onOpen("keep")}
					className={cn(
						LIST_ROW,
						"h-panel-row min-w-0 items-center rounded-sm px-4 text-left focus-visible:focus-ring-inset",
					)}
				>
					<McpListIcon look={look} />
					<span className="min-w-0 truncate tr-title-compact text-text-default">{server.name}</span>
					<span
						className={cn(
							"min-w-0 truncate tr-text-metadata",
							!calls && look === "attention" ? "text-feedback-warning" : "text-text-muted",
						)}
					>
						{calls ?? state}
					</span>
					{usage ? (
						<span className="justify-self-end whitespace-nowrap text-text-subtle tr-text-metadata tabular-nums">
							{relativeTime(t, usage.lastAt, now)}
						</span>
					) : null}
				</button>,
			)}
		</li>
	);
}

export function McpDetailHeader({
	server,
	authoritative,
	actions,
	onSetEnabled,
	onReconnect,
	onOpenSettings,
}: {
	server: McpServerResourceSummary;
	authoritative: boolean;
	actions: ResourceActions;
	onSetEnabled: (name: string, enabled: boolean) => void;
	onReconnect: (name: string) => void;
	onOpenSettings: () => void;
}) {
	const t = useT();
	const hintId = useId();
	const action = actions[mcpResourceId(server.name)];
	const offered = mcpRowActions(server);
	const onAction = (id: McpRowActionId) => {
		if (id === "settings") onOpenSettings();
		else if (id === "reconnect") onReconnect(server.name);
		else onSetEnabled(server.name, id === "enable");
	};
	return (
		<div
			data-testid="resource-mcp-detail"
			data-name={server.name}
			className="flex shrink-0 flex-col gap-8 border-border-muted border-b p-12"
		>
			<div className="flex min-w-0 flex-wrap items-center gap-8">
				<McpGlyph server={server} />
				<span className="min-w-0 truncate tr-title-dialog" title={server.name}>
					{server.name}
				</span>
				<McpStateText server={server} />
				<span className="flex-1" />
				{offered.map((item) => (
					<Button
						key={item.id}
						variant="outline"
						size="m"
						data-testid={`resource-mcp-${item.id}`}
						aria-describedby={item.id === "disable" || item.id === "enable" ? hintId : undefined}
						disabled={!authoritative || !!action?.pending}
						onClick={() => onAction(item.id)}
					>
						{t(item.label)}
					</Button>
				))}
			</div>
			<dl className="flex flex-wrap gap-x-16 gap-y-4 text-text-muted tr-text-metadata">
				<div className="flex gap-4">
					<dt className="text-text-default">{t("resources.detail.transport")}</dt>
					<dd>{transportLabel(t, server)}</dd>
				</div>
				{server.registered ? (
					<div className="flex gap-4">
						<dd>{t("resources.mcp.registered")}</dd>
					</div>
				) : null}
				{server.state === "pending-reload" ? (
					<div className="flex gap-4">
						<dd>{t("resources.mcp.pendingReload")}</dd>
					</div>
				) : null}
			</dl>
			{action?.error ? (
				<p role="alert" className="break-words text-feedback-error tr-text-metadata">
					{action.error}
				</p>
			) : null}
			{offered.some((item) => item.id === "disable" || item.id === "enable") ? (
				<p id={hintId} className="text-text-subtle tr-text-metadata">
					{t("resources.mcp.disableHint")}
				</p>
			) : null}
		</div>
	);
}
