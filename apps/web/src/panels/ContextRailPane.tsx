import {
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiCollapseDiagonalLine,
	RiRefreshLine,
} from "@remixicon/react";
import type { ContextBreakdown, ContextBreakdownItem } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useState } from "react";
import { compactChat } from "../chat/compaction";
import { formatTokens } from "../chat/SessionStatsBar";
import type { ChatAction } from "../lib";
import { selectChatPersisted, selectCompactionBlocker, useAppStore } from "../store";
import {
	barSegments,
	CELL_LOOK,
	type ContextCell,
	contextParts,
	formatShare,
	thresholdPosition,
	waffleSquares,
} from "./contextPaneModel";
import { useContextBreakdown } from "./useContextBreakdown";

const NO_ACTIONS: readonly ChatAction[] = [];

function ContextBar({ breakdown }: { breakdown: ContextBreakdown }) {
	const t = useT();
	const segments = barSegments(breakdown);
	const thresholdX = thresholdPosition(breakdown);
	const threshold = breakdown.autoCompact?.thresholdTokens ?? null;
	return (
		<div className="flex flex-col gap-4">
			<svg
				aria-hidden="true"
				data-testid="context-bar"
				viewBox="0 0 100 8"
				preserveAspectRatio="none"
				className="h-8 w-full overflow-visible rounded-sm bg-control-bg"
			>
				{segments.map((segment) => (
					<rect
						key={segment.cell}
						x={segment.x}
						y={0}
						width={segment.width}
						height={8}
						className={CELL_LOOK[segment.cell].fill}
					/>
				))}
				{thresholdX !== null ? (
					<line
						x1={thresholdX}
						x2={thresholdX}
						y1={-2}
						y2={10}
						strokeWidth={1.5}
						vectorEffect="non-scaling-stroke"
						className="stroke-text-default"
					/>
				) : null}
			</svg>
			{threshold !== null && thresholdX !== null ? (
				<span
					data-testid="context-threshold"
					className="self-end tr-text-metadata text-text-subtle tabular-nums"
				>
					{t("panels.context.threshold", { tokens: formatTokens(threshold) })}
				</span>
			) : null}
		</div>
	);
}

function Waffle({ breakdown }: { breakdown: ContextBreakdown }) {
	const t = useT();
	const cells = waffleSquares(breakdown);
	return (
		<div
			data-testid="context-waffle"
			role="img"
			aria-label={
				breakdown.contextWindow !== null
					? t("panels.context.waffleLabel", {
							share: formatShare(breakdown.usedTokens, breakdown.contextWindow),
						})
					: t("panels.context.waffleLabelNoWindow")
			}
			className="grid grid-cols-20 gap-2"
		>
			{cells.map(({ cell, key }) => (
				<span
					key={key}
					data-cell={cell}
					className={cn("aspect-square rounded-sm", CELL_LOOK[cell].swatch)}
				/>
			))}
		</div>
	);
}

function Figures({ tokens, whole }: { tokens: number; whole: number }) {
	return (
		<>
			<span className="text-right text-text-default tabular-nums">{formatTokens(tokens)}</span>
			<span className="min-w-40 text-right text-text-subtle tabular-nums">
				{formatShare(tokens, whole)}
			</span>
		</>
	);
}

export function ItemList({
	items,
	more,
	testId,
}: {
	items: readonly ContextBreakdownItem[];
	more: string | null;
	testId: string;
}) {
	return (
		<ul data-testid={testId} className="flex flex-col pb-4 pl-24">
			{items.map((item, index) => (
				<li
					key={index}
					className="flex min-h-panel-row items-center gap-8 tr-text-metadata text-text-muted"
				>
					<span title={item.label} className="min-w-0 flex-1 truncate">
						{item.label}
					</span>
					<span className="tabular-nums">{formatTokens(item.tokens)}</span>
				</li>
			))}
			{more ? (
				<li className="flex min-h-panel-row items-center tr-text-metadata text-text-subtle">
					{more}
				</li>
			) : null}
		</ul>
	);
}

function LegendRow({
	cell,
	tokens,
	whole,
	count,
	items,
	more,
}: {
	cell: ContextCell;
	tokens: number;
	whole: number;
	count?: number;
	items?: readonly ContextBreakdownItem[];
	more?: string | null;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const expandable = items !== undefined && items.length > 0;
	const label = (
		<span className="flex min-w-0 flex-1 items-center gap-8">
			<span
				aria-hidden="true"
				className={cn(
					"size-8 shrink-0 rounded-sm",
					CELL_LOOK[cell].swatch,
					cell === "free" && "outline outline-border-default",
				)}
			/>
			<span className="min-w-0 truncate text-text-default">{t(CELL_LOOK[cell].label)}</span>
			{count !== undefined && count > 0 ? (
				<span className="text-text-subtle tabular-nums">{count}</span>
			) : null}
		</span>
	);
	return (
		<li data-testid="context-row" data-cell={cell} className="flex flex-col">
			{expandable ? (
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
					className="flex min-h-panel-row items-center gap-8 rounded-sm px-4 text-left tr-text-ui hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
				>
					{open ? (
						<RiArrowDownSLine aria-hidden="true" className="size-12 shrink-0 text-text-subtle" />
					) : (
						<RiArrowRightSLine aria-hidden="true" className="size-12 shrink-0 text-text-subtle" />
					)}
					{label}
					<Figures tokens={tokens} whole={whole} />
				</button>
			) : (
				<div className="flex min-h-panel-row items-center gap-8 px-4 tr-text-ui">
					<span aria-hidden="true" className="size-12 shrink-0" />
					{label}
					<Figures tokens={tokens} whole={whole} />
				</div>
			)}
			{expandable && open ? (
				<ItemList items={items} more={more ?? null} testId={`context-items-${cell}`} />
			) : null}
		</li>
	);
}

export function ContextBreakdownView({
	breakdown,
	footer,
}: {
	breakdown: ContextBreakdown;
	footer?: ReactNode;
}) {
	const t = useT();
	const { whole } = contextParts(breakdown);
	const window = breakdown.contextWindow;
	const used = formatTokens(breakdown.usedTokens);
	return (
		<div
			data-testid="context-rail-pane"
			data-exact={breakdown.exact}
			className="h-full min-h-0 overflow-auto"
		>
			<div className="flex flex-col gap-16 p-16">
				<header className="flex flex-col gap-4">
					<div className="flex items-baseline justify-between gap-8">
						<span
							data-testid="context-used"
							className="tr-text-emphasis text-text-default tabular-nums"
						>
							{breakdown.exact ? null : <span title={t("panels.context.estimate")}>≈ </span>}
							{window !== null
								? t("panels.context.used", { used, window: formatTokens(window) })
								: t("panels.context.usedNoWindow", { used })}
						</span>
						{window !== null ? (
							<span
								data-testid="context-share"
								className="tr-text-emphasis text-primary tabular-nums"
							>
								{formatShare(breakdown.usedTokens, window)}
							</span>
						) : null}
					</div>
					<span className="truncate tr-text-metadata text-text-muted">
						{breakdown.model?.name ?? t("panels.context.noModel")}
					</span>
					{breakdown.exact ? null : (
						<span data-testid="context-estimate" className="tr-text-metadata text-text-subtle">
							{t("panels.context.estimate")}
						</span>
					)}
					{window === null ? (
						<span className="tr-text-metadata text-text-subtle">
							{t("panels.context.noWindow")}
						</span>
					) : null}
				</header>
				<ContextBar breakdown={breakdown} />
				<Waffle breakdown={breakdown} />
				<ul data-testid="context-legend" className="flex flex-col">
					{breakdown.categories
						.filter((category) => category.id !== "summary" || category.count > 0)
						.map((category) => (
							<LegendRow
								key={category.id}
								cell={category.id}
								tokens={category.tokens}
								whole={whole}
								count={category.count}
								items={category.items}
								more={
									category.id === "toolResults" && category.count > category.items.length
										? t("panels.context.heaviest", {
												shown: category.items.length,
												count: category.count,
											})
										: null
								}
							/>
						))}
					{breakdown.freeTokens !== null ? (
						<LegendRow cell="free" tokens={breakdown.freeTokens} whole={whole} />
					) : null}
					{breakdown.bufferTokens !== null && breakdown.autoCompact !== null ? (
						<LegendRow cell="buffer" tokens={breakdown.bufferTokens} whole={whole} />
					) : null}
				</ul>
				{footer}
				<p className="tr-text-metadata text-text-subtle">{t("panels.context.note")}</p>
			</div>
		</div>
	);
}

function ContextActions({
	workspaceId,
	sessionId,
	chatActions,
}: {
	workspaceId: string;
	sessionId: string;
	chatActions: readonly ChatAction[];
}) {
	const t = useT();
	const blocker = useAppStore((state) => selectCompactionBlocker(state, sessionId));
	const persisted = useAppStore((state) => selectChatPersisted(state, workspaceId, sessionId));
	const disabled = blocker !== null || !persisted;
	return (
		<div data-testid="context-actions" className="flex flex-wrap items-center gap-8">
			<Button
				variant="outline"
				size="m"
				iconLeft={RiCollapseDiagonalLine}
				data-testid="context-compact"
				data-blocker={blocker ?? undefined}
				loading={blocker === "compacting"}
				disabled={disabled}
				tooltip={
					blocker === "working" ? t("panels.context.compactBusy") : t("panels.context.compactHint")
				}
				wrapTrigger={disabled}
				onClick={() => compactChat(sessionId)}
			>
				{blocker === "compacting" ? t("panels.context.compacting") : t("panels.context.compact")}
			</Button>
			{persisted
				? chatActions.map((action) => (
						<Button
							key={action.id}
							variant="ghost"
							size="m"
							iconLeft={action.icon}
							data-testid="context-chat-action"
							data-action={action.id}
							onClick={() => action.run({ workspaceId, sessionId })}
						>
							{action.label}
						</Button>
					))
				: null}
		</div>
	);
}

export default function ContextRailPane({
	workspaceId,
	sessionId,
	chatActions = NO_ACTIONS,
}: {
	workspaceId: string;
	sessionId: string;
	chatActions?: readonly ChatAction[];
}) {
	const t = useT();
	const state = useContextBreakdown(sessionId);
	switch (state.kind) {
		case "unsupported":
			return (
				<div
					data-testid="context-rail-unsupported"
					className="flex h-full items-center justify-center p-16 text-center text-text-subtle tr-text-ui"
				>
					{t("panels.context.needsNewerHost")}
				</div>
			);
		case "loading":
			return <LoadingRegion rows={6} className="p-16" testId="context-rail-loading" />;
		case "failed":
			return (
				<div
					role="alert"
					data-testid="context-rail-failed"
					className="flex flex-col items-center gap-8 p-16 text-center text-text-subtle tr-text-ui"
				>
					<span>{t("panels.context.loadFailed")}</span>
					<Button variant="ghost" size="m" iconLeft={RiRefreshLine} onClick={state.retry}>
						{t("common.retry")}
					</Button>
				</div>
			);
		case "ready":
			return (
				<ContextBreakdownView
					breakdown={state.breakdown}
					footer={
						<ContextActions
							workspaceId={workspaceId}
							sessionId={sessionId}
							chatActions={chatActions}
						/>
					}
				/>
			);
	}
}
