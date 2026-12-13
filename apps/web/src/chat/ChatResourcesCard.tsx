import { Popover, PopoverAnchor, PopoverContent } from "@thinkrail/ui/popover";
import { cn } from "@thinkrail/ui/utils";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { DOUBLE_CLICK_SETTLE_MS } from "@/lib";
import {
	EMPTY_RUNTIME,
	type ResourcesCardEdge,
	selectLayoutToolShowing,
	selectResourcesCardEdge,
	useAppStore,
} from "@/store";
import type { ChatMessageOrder } from "./chatPreferences";
import { RESOURCES_OPENER } from "./IslandBubbles";
import { mcpServerUsage } from "./mcpServerCalls";
import {
	type ResourceOpenIntent,
	type ResourceOpenTarget,
	ResourcesCard,
	type ResourcesCardColumn,
	type ResourcesCardPlacement,
	type ResourcesCardProps,
} from "./resources";
import { openResourceTab } from "./resourceTabs";
import { useResourcePreview } from "./useResourcePreview";

export function resourcesCardPlacement({
	available,
	toolShown,
	pinned,
	attention,
	open,
}: {
	available: boolean;
	toolShown: boolean;
	pinned: boolean;
	attention: boolean;
	open: boolean;
}): ResourcesCardPlacement | null {
	if (!available || toolShown || !attention) return null;
	return pinned ? "docked" : open ? "floating" : null;
}

export function resourcesCardCoversLatest({
	placement,
	edge,
	order,
}: {
	placement: ResourcesCardPlacement | null;
	edge: ResourcesCardEdge;
	order: ChatMessageOrder;
}): boolean {
	return placement === "floating" && (edge === "header") === (order === "newest-first");
}

interface CardState {
	open: boolean;
	highlight: ResourcesCardColumn | null;
}

const CLOSED: CardState = { open: false, highlight: null };

export function useResourcesCard({
	workspaceId,
	sessionId,
	available,
	attention,
}: {
	workspaceId: string;
	sessionId: string;
	available: boolean;
	attention: boolean;
}) {
	const pinned = useAppStore((state) => state.resourcesCardPinned);
	const edge = useAppStore(selectResourcesCardEdge);
	const order = useAppStore((state) => state.chatMessageOrder);
	const toolShown = useAppStore((state) =>
		selectLayoutToolShowing(state, workspaceId, "resources"),
	);
	const [state, setState] = useState(CLOSED);
	const placement = resourcesCardPlacement({
		available,
		toolShown,
		pinned,
		attention,
		open: state.open,
	});
	const opener = useRef<HTMLElement | null>(null);
	const pinRef = useRef<HTMLButtonElement>(null);
	const focusPin = useRef(false);
	const pendingPreview = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	useEffect(() => {
		if (placement !== "docked" || !focusPin.current) return;
		focusPin.current = false;
		pinRef.current?.focus();
	}, [placement]);

	const floating = placement === "floating";
	useEffect(() => {
		if (!floating) setState((current) => (current.open ? { ...current, open: false } : current));
	}, [floating]);
	useEffect(() => {
		if (!placement) clearTimeout(pendingPreview.current);
	}, [placement]);
	useEffect(() => () => clearTimeout(pendingPreview.current), []);
	const cancelPreview = useCallback(() => clearTimeout(pendingPreview.current), []);
	const dismiss = () => {
		cancelPreview();
		setState(CLOSED);
	};

	const revealTool = () => useAppStore.getState().requestToolView(workspaceId, "resources");

	const open = (column: ResourcesCardColumn, from: HTMLElement | null) => {
		if (toolShown) {
			revealTool();
			return;
		}
		opener.current = from;
		const toggleOff = placement === "floating" && state.highlight === column;
		setState(toggleOff ? CLOSED : { open: placement !== "docked", highlight: column });
	};

	const togglePin = () => {
		const next = !pinned;
		const nextOpen = next ? !attention : true;
		const nextPlacement = resourcesCardPlacement({
			available,
			toolShown,
			pinned: next,
			attention,
			open: nextOpen,
		});
		focusPin.current = nextPlacement !== placement;
		useAppStore.getState().setResourcesCardPinned(next);
		setState({ ...state, open: nextOpen });
	};

	const openResource = (target: ResourceOpenTarget, intent: ResourceOpenIntent) => {
		clearTimeout(pendingPreview.current);
		const tab = { sessionId, ...target };
		if (intent === "keep") openResourceTab(workspaceId, tab, "keep");
		else
			pendingPreview.current = setTimeout(
				() => openResourceTab(workspaceId, tab, "preview"),
				DOUBLE_CLICK_SETTLE_MS,
			);
	};

	return {
		placement,
		edge,
		coversLatest: resourcesCardCoversLatest({ placement, edge, order }),
		pinned,
		highlight: placement ? state.highlight : null,
		opener,
		pinRef,
		focusPin,
		open,
		close: dismiss,
		cancelPreview,
		openAll: () => {
			dismiss();
			revealTool();
		},
		togglePin,
		openResource,
	};
}

export type ResourcesCardController = ReturnType<typeof useResourcesCard>;

export type ChatResourcesCardData = Pick<
	ResourcesCardProps,
	| "commands"
	| "subagents"
	| "mcpServers"
	| "now"
	| "authoritative"
	| "staleness"
	| "actions"
	| "onOpenMcpSettings"
	| "onStopCommand"
	| "onStopSubagent"
>;

function useMcpUsage(sessionId: string, servers: ChatResourcesCardData["mcpServers"]) {
	const { turns, toolResults } = useAppStore(
		useShallow((state) => {
			const runtime = state.sessions[sessionId] ?? EMPTY_RUNTIME;
			return { turns: runtime.turns, toolResults: runtime.toolResults };
		}),
	);
	return useMemo(
		() =>
			servers
				? mcpServerUsage(
						turns,
						toolResults,
						servers.map((server) => server.name),
					)
				: undefined,
		[turns, toolResults, servers],
	);
}

interface ShownCardProps {
	workspaceId: string;
	sessionId: string;
	card: ResourcesCardController;
	data: ChatResourcesCardData;
}

function ShownCard({
	workspaceId,
	sessionId,
	placement,
	card,
	data,
}: ShownCardProps & { placement: ResourcesCardPlacement }) {
	const mcpUsage = useMcpUsage(sessionId, data.mcpServers);
	const preview = useResourcePreview(workspaceId, sessionId, data.mcpServers);
	return (
		<ResourcesCard
			{...data}
			mcpUsage={mcpUsage}
			preview={preview}
			previewSide={card.edge === "header" ? "bottom" : "top"}
			placement={placement}
			pinned={card.pinned}
			highlight={card.highlight}
			pinRef={card.pinRef}
			onOpen={card.openResource}
			onOpenAll={card.openAll}
			onTogglePin={card.togglePin}
			onClose={card.close}
		/>
	);
}

export function DockedResourcesCard({ workspaceId, sessionId, card, data }: ShownCardProps) {
	if (card.placement !== "docked") return null;
	return (
		<div
			className={cn(
				"max-h-[40cqh] w-full shrink-0 overflow-y-auto overflow-x-hidden border-border-muted bg-container-workspace-bg",
				card.edge === "header" ? "border-b" : "border-t",
			)}
		>
			<ShownCard
				workspaceId={workspaceId}
				sessionId={sessionId}
				placement="docked"
				card={card}
				data={data}
			/>
		</div>
	);
}

function focusTarget(content: HTMLElement, card: ResourcesCardController): HTMLElement {
	if (card.focusPin.current) {
		card.focusPin.current = false;
		if (card.pinRef.current) return card.pinRef.current;
	}
	return (
		content.querySelector<HTMLElement>('[data-highlighted="true"] li button') ??
		content.querySelector<HTMLElement>("li button") ??
		content
	);
}

export function FloatingResourcesCard({
	workspaceId,
	sessionId,
	card,
	data,
	boundary,
}: ShownCardProps & { boundary: HTMLElement | null }) {
	const outside = useRef(false);
	const content: RefObject<HTMLDivElement | null> = useRef(null);
	const floating = card.placement === "floating";
	const { cancelPreview } = card;
	useEffect(() => {
		if (!floating) return;
		const onPointerDown = (event: PointerEvent) => {
			const { target } = event;
			if (!(target instanceof Node) || content.current?.contains(target)) return;
			if (target instanceof Element && target.closest(`[${RESOURCES_OPENER}]`)) return;
			cancelPreview();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => document.removeEventListener("pointerdown", onPointerDown, true);
	}, [floating, cancelPreview]);
	if (!floating) return null;
	const opensDown = card.edge === "header";
	return (
		<Popover
			open
			onOpenChange={(next) => {
				if (!next) card.close();
			}}
		>
			<div
				aria-hidden
				className={cn("pointer-events-none absolute inset-x-0", opensDown ? "bottom-0" : "top-0")}
			>
				<PopoverAnchor className="h-0 w-full" />
			</div>
			<PopoverContent
				ref={content}
				side={opensDown ? "bottom" : "top"}
				align="center"
				sideOffset={0}
				{...(boundary ? { collisionBoundary: boundary } : {})}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					if (content.current) focusTarget(content.current, card).focus();
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					const from = card.opener.current;
					const lost = !document.activeElement || document.activeElement === document.body;
					if (lost && !outside.current && from?.isConnected) from.focus();
					outside.current = false;
				}}
				onInteractOutside={(event) => {
					if (event.target instanceof Element && event.target.closest(`[${RESOURCES_OPENER}]`))
						event.preventDefault();
					else outside.current = true;
				}}
				className="max-h-[min(420px,var(--radix-popover-content-available-height))] w-[var(--radix-popover-trigger-width)] overflow-y-auto overflow-x-hidden rounded-none border-0 border-y border-border-muted bg-container-workspace-bg"
			>
				<ShownCard
					workspaceId={workspaceId}
					sessionId={sessionId}
					placement="floating"
					card={card}
					data={data}
				/>
			</PopoverContent>
		</Popover>
	);
}
