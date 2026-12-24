import {
	RiCheckLine as Check,
	RiArrowRightSLine as ChevronRight,
	RiLoader4Line as Loader2,
	RiCloseLine as X,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import { CONTENT_WIDTH_BREAKOUT } from "./contentWidth";
import { ToolPromptSlot } from "./ExtUiPrompt";
import { useFold } from "./foldState";
import { AnsweredBy } from "./sharedChat";
import { ToolRendererBody } from "./ToolRendererBody";
import {
	getToolFrame,
	getToolSummary,
	getToolWidth,
	resolveProminence,
	useToolRegistry,
} from "./toolRegistry";
import type { ToolResultState } from "./types";

export function ToolCard({
	toolCallId,
	toolName,
	args,
	tool,
	dead = false,
	streaming,
	workspaceRoot,
	onOpenFile,
}: {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	tool: ToolResultState | undefined;
	dead?: boolean;
	streaming: boolean;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const status = tool?.status ?? (dead ? "error" : "running");
	const isError = status === "error";
	const renderProps = {
		toolCallId,
		toolName,
		args,
		result: tool?.raw,
		status,
		workspaceRoot,
		onOpenFile,
		streaming,
	};
	const registry = useToolRegistry();
	const summary = getToolSummary(t, toolName, renderProps, registry);
	const contentWidth = getToolWidth(toolName, registry) === "content";
	const row = getToolFrame(toolName, registry) === "row";

	const autoExpand =
		isError || (resolveProminence(toolName, registry).defaultExpanded && status === "done");
	const [expanded, toggle, toggleRef] = useFold(toolCallId, autoExpand);

	return (
		<div
			data-testid="tool-card"
			data-chat-fold-root
			data-tool={toolName}
			data-status={status}
			data-expanded={expanded}
			data-frame={row ? "row" : "card"}
			className={cn(
				row
					? "text-text-muted tr-text-metadata"
					: "rounded-sm border border-border-default bg-container-elevated-bg",
				contentWidth && CONTENT_WIDTH_BREAKOUT,
			)}
		>
			<button
				ref={toggleRef}
				type="button"
				data-testid="tool-card-toggle"
				data-chat-item-toggle
				aria-expanded={expanded}
				onClick={toggle}
				className={cn(
					"flex w-full cursor-pointer select-none items-center gap-4 text-left tr-text-metadata focus-visible:focus-ring-inset",
					row
						? "min-h-activity-row rounded-sm px-4 hover:bg-control-bg-hovered"
						: "min-h-[calc(var(--activity-row-height)+var(--space-4))] px-8",
					contentWidth && "[contain:inline-size]",
				)}
			>
				{status === "running" ? (
					<Loader2 className="size-12 shrink-0 animate-spin text-text-muted motion-reduce:animate-none" />
				) : isError ? (
					<X className="size-12 shrink-0 text-feedback-error" />
				) : (
					<Check className="size-12 shrink-0 text-feedback-success" />
				)}
				<span className="shrink-0 text-text-default">{toolName}</span>
				{summary ? (
					<span className="min-w-0 flex-1 truncate text-text-muted" title={summary}>
						{summary}
					</span>
				) : (
					<span className="flex-1" />
				)}
				<ChevronRight
					className={`size-16 shrink-0 text-text-muted transition-transform ${expanded ? "rotate-90" : ""}`}
				/>
			</button>
			{expanded ? (
				<div
					className={cn(
						row ? "mt-2 mb-4 ml-8 border-border-muted border-l pl-12" : "px-8 pb-4",
						isError && "text-feedback-error",
					)}
				>
					<ToolRendererBody {...renderProps} imageLabel={summary} />
				</div>
			) : null}
			<ToolPromptSlot toolCallId={toolCallId} className={row ? "my-4 ml-16" : "mx-8 mb-8"} />
			<AnsweredBy author={tool?.answeredBy} className="mx-8 mb-4" />
		</div>
	);
}
