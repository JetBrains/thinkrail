import {
	RiBookOpenLine as BookOpen,
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
	RiArrowUpSLine as ChevronUp,
	RiErrorWarningLine as CircleAlert,
	RiTimeLine as Clock,
	RiEyeLine as Eye,
	RiFileTextLine as FileText,
	RiContractUpDownLine as FoldVertical,
	RiLoopRightLine as RotateCw,
	RiShapesLine as Shapes,
	RiStackLine as Stack,
	RiStopCircleLine as StopCircle,
	RiToolsLine as Wrench,
} from "@remixicon/react";
import type {
	ChatHandoffDetails,
	ContinueInWorkspaceRequestDetails,
	GitDiffScope,
	ReviewFixDetails,
	WireImage,
	WireUserMessage,
} from "@thinkrail/contracts";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { localeOf, type Translator, useT } from "@thinkrail/locales/react";
import { Button, InlineButton, withIconClass } from "@thinkrail/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@thinkrail/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import {
	memo,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import { CustomIcon } from "@/components/CustomIcon";
import { parseSkillInvocation, projectRelativePath, type SkillInvocation, userText } from "@/lib";
import { ActivityGroup } from "./ActivityGroup";
import { mentionSpans, type RecordedMention, spellsMention } from "./agentMentions";
import {
	type AssistantFailure,
	errorTurnText,
	fallbacksRejected,
	subscriptionLimit,
} from "./assistantFailure";
import { AssistantMarkdown } from "./assistantLinks";
import { BackgroundCommandResult, SubagentResult } from "./BackgroundResult";
import { useChatActions } from "./ChatActions";
import { ChatImage } from "./ChatImage";
import { CopyButton } from "./CopyButton";
import { CONTENT_WIDTH_BREAKOUT } from "./contentWidth";
import { NoticeLink } from "./ExtraUsageNotice";
import { ToolPromptSlot } from "./ExtUiPrompt";
import { FileChip } from "./FileChip";
import type { OpenChatFile } from "./fileTargets";
import { useFold, useSelection } from "./foldState";
import { Markdown } from "./Markdown";
import { MentionAgentsContext } from "./mentionAgentsContext";
import { ReviewPackageComments } from "./ReviewPackageComments";
import { parseReviewPackage, reviewFixCommentsToItems, reviewPackageLabel } from "./reviewPackage";
import { type ChatRow, LARGE_USER_MESSAGE, type TurnDividerData } from "./rows";
import { formatElapsed, formatTokens } from "./SessionStatsBar";
import { ToolCard } from "./ToolCard";
import { ToolRendererBody } from "./ToolRendererBody";
import { getToolChrome, getToolSummary, getToolWidth, useToolRegistry } from "./toolRegistry";
import type { CompactionState } from "./types";

function ChatTurnViewImpl({
	row,
	workspaceRoot,
	onOpenFile,
	agentResponded,
	isFinalAnswer,
	onOpenSpec,
	onOpenChange,
	onReviewTurn,
	onReveal,
	onTryAgain,
	stillRunning,
}: {
	row: ChatRow;
	workspaceRoot?: string | undefined;
	onOpenFile?: OpenChatFile | undefined;
	agentResponded: boolean;
	isFinalAnswer: boolean;
	onOpenSpec?: ((path: string) => void) | undefined;
	onOpenChange?: ((path: string) => void) | undefined;
	onReviewTurn?: ((scope: GitDiffScope) => void) | undefined;
	onReveal?: ((tab: DividerReveal) => void) | undefined;
	onTryAgain?: (() => void) | undefined;
	/** Live-resource deep link for this chat's latest turn divider only. */
	stillRunning?: StillRunning | undefined;
}) {
	switch (row.kind) {
		case "user":
			return (
				<UserTurn
					id={row.id}
					message={row.message}
					attachmentNames={row.attachmentNames}
					mentions={row.mentions}
					agentResponded={agentResponded}
				/>
			);
		case "system":
			return <SystemTurn text={row.text} />;
		case "error":
			return (
				<ErrorTurn
					text={row.text}
					failure={row.failure}
					onTryAgain={row.recovery === "try-again" ? onTryAgain : undefined}
				/>
			);
		case "compaction":
			return row.summary !== undefined && row.tokensBefore !== undefined ? (
				<CompactionTurn
					id={row.id}
					summary={row.summary}
					tokensBefore={row.tokensBefore}
					tokensAfter={row.tokensAfter}
					resuming={row.resuming}
				/>
			) : (
				<CompactionNotice {...row} />
			);
		case "retry":
			return (
				<RetryIndicator
					source={row.source}
					attempt={row.attempt}
					maxAttempts={row.maxAttempts}
					delayMs={row.delayMs}
				/>
			);
		case "markdown":
			return (
				<MessageWithCopy
					messageRole="assistant"
					side="left"
					copyable={isFinalAnswer}
					getText={() => row.text}
				>
					<div
						className={cn(
							"tr-text-reading text-text-default",
							isFinalAnswer &&
								"w-full min-w-0 pl-24 [&>div>*:last-child]:mb-0 [&_ol]:list-inside [&_ul]:list-inside [&_li>p:first-child]:inline",
						)}
					>
						<AssistantMarkdown
							text={row.text}
							workspaceRoot={workspaceRoot}
							onOpenFile={onOpenFile}
						/>
					</div>
				</MessageWithCopy>
			);
		case "backgroundCommandCompletion":
			return <BackgroundCommandResult id={row.id} details={row.details} />;
		case "subagentCompletion":
			return <SubagentResult id={row.id} details={row.details} text={row.text} />;
		case "reviewFix":
			return <ReviewFixCard id={row.id} details={row.details} />;
		case "continuationRequest":
			return <ContinuationRequestCard details={row.details} />;
		case "handoff":
			return <HandoffCard details={row.details} />;
		case "tool":
			return <ToolRow row={row} workspaceRoot={workspaceRoot} onOpenFile={onOpenFile} />;
		case "activity":
			return (
				<ActivityGroup
					id={row.id}
					steps={row.steps}
					live={row.live}
					workspaceRoot={workspaceRoot}
					onOpenFile={onOpenFile}
				/>
			);
		case "divider":
			return (
				<TurnDivider
					id={row.id}
					data={row.data}
					workspaceRoot={workspaceRoot}
					onOpenSpec={onOpenSpec ?? (() => {})}
					onOpenChange={onOpenChange ?? (() => {})}
					onOpenArtifact={onOpenFile ?? (() => {})}
					onReviewTurn={onReviewTurn}
					onReveal={onReveal ?? (() => {})}
					stillRunning={stillRunning}
				/>
			);
		default:
			return null;
	}
}

/**
 * Memoized so unchanged rows skip re-render while the agent streams. Relies on stable row identity for
 * unchanged rows (`stabilizeRows`) and stable callback/prop identity from the transcript.
 */
export const ChatTurnView = memo(ChatTurnViewImpl);

function userAttachments(content: WireUserMessage["content"], names?: string[]) {
	if (typeof content === "string") return [];
	return content
		.filter((c) => c.type === "image")
		.map((img, i) => ({ key: `attachment-${i}`, label: names?.[i] ?? img.mimeType, img }));
}

const USER_BUBBLE_BASE =
	"whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8 tr-text-reading text-text-muted";
const USER_BUBBLE = cn("max-w-[85%]", USER_BUBBLE_BASE);

// In unbounded chat-width mode the transcript row is a fixed measure that can be far wider than the
// pane; a right-aligned user bubble would otherwise sit off-screen and clip on the left. Cap the
// user side to the pane's content width (the container-query width minus both `--chat-gutter`s,
// the same terms the transcript-width calc uses) only in that mode — so a user bubble matches
// its bounded-mode width and stays fully visible. Bounded mode never matches the selector.
const USER_SIDE_UNBOUNDED_CLAMP =
	"[[data-line-width-bounded=false]_&]:max-w-[calc(100cqw-2*var(--chat-gutter))]";

function AttachmentChip({ label, img }: { label: string; img: WireImage }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	return (
		<>
			<FileChip
				data-testid="chat-attachment-chip"
				title={label}
				aria-label={t("chat.turn.viewAttachment", { label })}
				onClick={() => setOpen(true)}
				label={label}
			/>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent size="fit" data-testid="chat-attachment-dialog" className="gap-8">
					<DialogHeader>
						<DialogTitle>{label}</DialogTitle>
					</DialogHeader>
					<div className="relative min-h-0 flex-1 overflow-auto">
						<ChatImage image={img} label={label} fit="screen" />
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}
function MessageWithCopy({
	messageRole,
	side,
	copyable = true,
	getText,
	children,
}: {
	messageRole: "user" | "assistant";
	side: "left" | "right";
	copyable?: boolean;
	getText: () => string;
	children: ReactNode;
}) {
	return (
		<div
			data-testid="chat-message"
			data-role={messageRole}
			className={cn(
				copyable && "group relative flex flex-col",
				copyable && (side === "right" ? "items-end" : "items-start"),
				side === "right" && USER_SIDE_UNBOUNDED_CLAMP,
			)}
		>
			{children}
			{copyable ? (
				<CopyButton
					getText={getText}
					className={cn("absolute z-10", side === "right" ? "right-0 bottom-8" : "bottom-0 left-0")}
				/>
			) : null}
		</div>
	);
}

function UserTurn({
	id,
	message,
	attachmentNames,
	mentions,
	agentResponded,
}: {
	id: string;
	message: WireUserMessage;
	attachmentNames?: string[] | undefined;
	mentions?: RecordedMention[] | undefined;
	agentResponded: boolean;
}) {
	const t = useT();
	const text = userText(message.content);
	const attachments = userAttachments(message.content, attachmentNames);
	const skill = parseSkillInvocation(text);
	if (skill) {
		return (
			<div
				data-testid="chat-message"
				data-role="user"
				className={cn("flex justify-end", USER_SIDE_UNBOUNDED_CLAMP)}
			>
				<div className="flex w-full flex-col items-end gap-4">
					<SkillInvocationCard foldId={`${id}:skill`} invocation={skill} />
					{skill.userMessage ? (
						<div data-testid="skill-user-request" className={USER_BUBBLE}>
							{mentions ? (
								<MentionedText text={skill.userMessage} mentions={mentions} />
							) : (
								skill.userMessage
							)}
						</div>
					) : null}
				</div>
			</div>
		);
	}

	const review = parseReviewPackage(text);
	if (review) {
		return (
			<div
				data-testid="chat-message"
				data-role="user"
				className={cn("flex justify-end", USER_SIDE_UNBOUNDED_CLAMP)}
			>
				<div className={USER_BUBBLE}>
					{attachments.length > 0 ? (
						<div className="flex flex-wrap gap-4 pb-4" data-testid="chat-message-images">
							{attachments.map(({ key, label, img }) => (
								<AttachmentChip key={key} label={label} img={img} />
							))}
						</div>
					) : null}
					<div data-testid="review-package-card" className="whitespace-normal">
						<span data-testid="review-package-summary" className="block text-text-default">
							{reviewPackageLabel(t, review)}
						</span>
						<ReviewPackageComments foldPrefix={id} items={review.items} />
					</div>
				</div>
			</div>
		);
	}

	return (
		<PlainUserTurn
			id={id}
			text={text}
			attachments={attachments}
			mentions={mentions}
			agentResponded={agentResponded}
		/>
	);
}

function MentionTag({ mention, spelling }: { mention: RecordedMention; spelling: string }) {
	const t = useT();
	const agents = useContext(MentionAgentsContext);
	const agent = agents?.find(
		(candidate) => candidate.name === mention.name && candidate.system === mention.system,
	);
	const gone = agents !== null && !agent;
	return (
		<Tooltip>
			<TooltipTrigger
				data-testid="user-mention"
				data-mention-state={gone ? "gone" : "live"}
				className={cn(
					"inline cursor-default rounded-xs focus-visible:focus-ring",
					gone ? "bg-control-bg-hovered text-text-muted" : "bg-primary-soft text-text-default",
				)}
			>
				@{spelling}
			</TooltipTrigger>
			<TooltipContent data-testid="user-mention-tooltip" className="max-w-[20rem]">
				<span className="block text-text-default">{mention.name}</span>
				<span className="block text-text-muted">
					{gone ? t("chat.mentions.gone") : (agent?.summary ?? "")}
				</span>
			</TooltipContent>
		</Tooltip>
	);
}

function MentionedText({ text, mentions }: { text: string; mentions: RecordedMention[] }) {
	const parts: ReactNode[] = [];
	let cursor = 0;
	for (const span of mentionSpans(text)) {
		const mention = mentions.find((candidate) => spellsMention(candidate, span.spelling));
		if (!mention) continue;
		if (span.start > cursor) parts.push(text.slice(cursor, span.start));
		parts.push(<MentionTag key={span.start} mention={mention} spelling={span.spelling} />);
		cursor = span.end;
	}
	if (cursor < text.length) parts.push(text.slice(cursor));
	return parts;
}

function PlainUserTurn({
	id,
	text,
	attachments,
	mentions,
	agentResponded,
}: {
	id: string;
	text: string;
	attachments: ReturnType<typeof userAttachments>;
	mentions?: RecordedMention[] | undefined;
	agentResponded: boolean;
}) {
	const t = useT();
	const large = text.length > LARGE_USER_MESSAGE;
	const [expanded, toggle, toggleRef] = useFold(`${id}:user-collapse`, !agentResponded);
	const collapsed = large && !expanded;
	return (
		<MessageWithCopy messageRole="user" side="right" getText={() => text}>
			<div data-chat-fold-root className="flex w-fit max-w-[85%] flex-col items-end">
				<div className={cn(USER_BUBBLE_BASE, "pr-24")}>
					{attachments.length > 0 ? (
						<div className="flex flex-wrap gap-4 pb-4" data-testid="chat-message-images">
							{attachments.map(({ key, label, img }) => (
								<AttachmentChip key={key} label={label} img={img} />
							))}
						</div>
					) : null}
					<div
						data-testid="user-message-body"
						data-collapsed={collapsed || undefined}
						className={cn(
							collapsed
								? "line-clamp-3"
								: large && "max-h-[60vh] overflow-y-auto overscroll-contain",
						)}
					>
						{mentions ? <MentionedText text={text} mentions={mentions} /> : text}
					</div>
					{large ? (
						<button
							ref={toggleRef}
							type="button"
							data-testid="user-message-toggle"
							data-chat-item-toggle
							aria-expanded={expanded}
							onClick={toggle}
							className="mt-4 flex items-center gap-4 tr-text-metadata text-text-subtle hover:text-text-default"
						>
							{expanded ? (
								<ChevronUp className="size-16 shrink-0" />
							) : (
								<ChevronDown className="size-16 shrink-0" />
							)}
							{expanded ? t("chat.turn.showLess") : t("chat.turn.showMore")}
						</button>
					) : null}
				</div>
			</div>
		</MessageWithCopy>
	);
}

function SkillInvocationCard({
	foldId,
	invocation,
}: {
	foldId: string;
	invocation: SkillInvocation;
}) {
	const t = useT();
	const [expanded, toggle, toggleRef] = useFold(foldId);
	return (
		<div
			data-testid="skill-invocation-card"
			data-chat-fold-root
			data-expanded={expanded}
			className="max-w-[85%] overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg"
		>
			<button
				ref={toggleRef}
				type="button"
				data-testid="skill-invocation-toggle"
				data-chat-item-toggle
				aria-expanded={expanded}
				aria-label={
					expanded
						? t("chat.turn.hideSkillInstructions", { skill: invocation.name })
						: t("chat.turn.showSkillInstructions", { skill: invocation.name })
				}
				onClick={toggle}
				className="flex w-full items-center gap-4 px-12 py-8 text-left transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				<BookOpen className="size-14 shrink-0 text-text-muted" aria-hidden="true" />
				<span className="shrink-0 tr-text-ui text-text-muted">{t("chat.turn.skill")}</span>
				<span className="shrink-0 text-text-subtle" aria-hidden="true">
					·
				</span>
				<span
					data-testid="skill-invocation-name"
					className="min-w-0 flex-1 truncate tr-code-text text-text-default"
				>
					{invocation.name}
				</span>
				{expanded ? (
					<ChevronDown className="size-16 shrink-0 text-text-muted" aria-hidden="true" />
				) : (
					<ChevronRight className="size-16 shrink-0 text-text-muted" aria-hidden="true" />
				)}
			</button>
			{expanded ? (
				<div
					data-testid="skill-invocation-content"
					className="border-bubble-user-border border-t px-12 py-8 text-text-muted"
				>
					<Markdown text={invocation.content} />
				</div>
			) : null}
		</div>
	);
}

function ReviewFixCard({ id, details }: { id: string; details: ReviewFixDetails }) {
	const t = useT();
	const items = reviewFixCommentsToItems(details.comments);
	const summary =
		details.comments.length > 0
			? t("chat.turn.reviewFixFindings", {
					item: details.itemTitle,
					count: details.comments.length,
				})
			: t("chat.turn.reviewFix", { item: details.itemTitle });
	return (
		<div
			data-testid="review-fix-card"
			className="max-w-[85%] overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8"
		>
			<span data-testid="review-fix-summary" className="block tr-text-reading text-text-default">
				{summary}
			</span>
			{details.note ? (
				<p
					data-testid="review-fix-note"
					className="mt-4 whitespace-pre-wrap tr-text-reading text-text-muted"
				>
					{details.note}
				</p>
			) : null}
			{items.length > 0 ? <ReviewPackageComments foldPrefix={id} items={items} /> : null}
		</div>
	);
}

const HOST_CARD_CLASS =
	"max-w-[85%] overflow-hidden rounded-lg border border-bubble-user-border bg-clip-padding bg-bubble-user-bg px-12 py-8";

function ContinuationRequestCard({ details }: { details: ContinueInWorkspaceRequestDetails }) {
	const t = useT();
	const actions = useChatActions();
	const continuation = actions?.continuationOf?.(details.operationId);
	const phase = continuation?.phase ?? "summarizing";
	const status =
		phase === "requested"
			? t("chat.turn.continuation.requested")
			: phase === "summarizing"
				? t("chat.turn.continuation.summarizing")
				: phase === "creating"
					? t("chat.turn.continuation.creating")
					: phase === "started"
						? continuation?.firstMessage === "failed"
							? t("chat.turn.continuation.startedNoMessage")
							: t("chat.turn.continuation.started")
						: phase === "lost"
							? t("chat.turn.continuation.lost")
							: t("chat.turn.continuation.failed", { reason: continuation?.reason ?? "" });
	const opened =
		phase === "started" && continuation?.workspaceId
			? {
					workspaceId: continuation.workspaceId,
					projectId: continuation.projectId,
					sessionId: continuation.sessionId,
				}
			: null;
	return (
		<div data-testid="continuation-card" data-phase={phase} className={HOST_CARD_CLASS}>
			<span className="block tr-text-reading text-text-default">
				{t("chat.turn.continuation.title", { project: details.projectName })}
			</span>
			<p
				data-testid="continuation-status"
				className={cn(
					"mt-4 tr-text-metadata",
					phase === "failed" || phase === "lost" ? "text-feedback-error" : "text-text-muted",
				)}
			>
				{status}
			</p>
			{opened ? (
				<Button
					type="button"
					variant="outline"
					size="m"
					data-testid="continuation-open"
					className="mt-8"
					onClick={() => actions?.openWorkspace?.(opened)}
				>
					{t("chat.turn.continuation.open")}
				</Button>
			) : phase === "failed" || phase === "lost" ? (
				<Button
					type="button"
					variant="outline"
					size="m"
					data-testid="continuation-retry"
					className="mt-8"
					onClick={() => actions?.retryContinuation?.(details)}
				>
					{t("chat.turn.continuation.retry")}
				</Button>
			) : null}
		</div>
	);
}

function HandoffCard({ details }: { details: ChatHandoffDetails }) {
	const t = useT();
	const actions = useChatActions();
	return (
		<div data-testid="handoff-card" className={HOST_CARD_CLASS}>
			<span className="block tr-text-reading text-text-default">
				{details.sourceTitle
					? t("chat.turn.handoff.titled", { title: details.sourceTitle })
					: t("chat.turn.handoff.title")}
			</span>
			<div
				data-testid="handoff-summary"
				className="mt-4 tr-text-reading text-text-muted [&>div>*:last-child]:mb-0"
			>
				<Markdown text={details.summary} />
			</div>
			<Button
				type="button"
				variant="outline"
				size="m"
				data-testid="handoff-open-source"
				className="mt-8"
				onClick={() => actions?.openHandoffSource?.(details)}
			>
				{t("chat.turn.handoff.open")}
			</Button>
		</div>
	);
}

function ToolRow({
	row,
	workspaceRoot,
	onOpenFile,
}: {
	row: Extract<ChatRow, { kind: "tool" }>;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const registry = useToolRegistry();
	if (getToolChrome(row.toolName, registry) === "bare") {
		const renderProps: ToolRenderProps = {
			toolCallId: row.toolCallId,
			toolName: row.toolName,
			args: row.args,
			result: row.tool?.raw,
			status: row.tool?.status ?? (row.dead ? "error" : "running"),
			workspaceRoot,
			onOpenFile,
			streaming: row.streaming,
		};
		return (
			<div
				className={cn(
					"tr-text-ui text-text-default",
					getToolWidth(row.toolName, registry) === "content" && CONTENT_WIDTH_BREAKOUT,
				)}
			>
				<ToolRendererBody
					{...renderProps}
					imageLabel={getToolSummary(t, row.toolName, renderProps, registry)}
				/>
				<ToolPromptSlot toolCallId={row.toolCallId} className="mt-8" />
			</div>
		);
	}
	return (
		<ToolCard
			toolCallId={row.toolCallId}
			toolName={row.toolName}
			args={row.args}
			tool={row.tool}
			dead={row.dead}
			streaming={row.streaming}
			workspaceRoot={workspaceRoot}
			onOpenFile={onOpenFile}
		/>
	);
}

function SystemTurn({ text }: { text: string }) {
	return (
		<div
			data-testid="chat-message"
			data-role="system"
			className="text-center text-text-muted tr-text-metadata"
		>
			{text}
		</div>
	);
}

function CompactionTurn({
	id,
	summary,
	tokensBefore,
	tokensAfter,
	resuming,
}: {
	id: string;
	summary: string;
	tokensBefore: number;
	tokensAfter?: number | undefined;
	resuming?: boolean | undefined;
}) {
	const t = useT();
	const [open, toggle, toggleRef] = useFold(id);
	const label = resuming ? t("chat.compaction.resuming") : t("chat.compaction.done");
	const tokens =
		tokensAfter === undefined
			? t("chat.compaction.tokens", { tokens: formatTokens(tokensBefore) })
			: t("chat.compaction.tokensChange", {
					before: formatTokens(tokensBefore),
					after: formatTokens(tokensAfter),
				});
	return (
		<div data-testid="chat-compaction" data-chat-fold-root className="flex flex-col gap-8">
			<button
				ref={toggleRef}
				type="button"
				data-chat-item-toggle
				aria-expanded={open}
				onClick={toggle}
				className="flex items-center gap-8 text-text-muted tr-text-metadata hover:text-text-default"
			>
				<span className="h-px flex-1 bg-border-default" />
				{open ? <ChevronDown className="size-16" /> : <ChevronRight className="size-16" />}
				<span>
					{label} ({tokens})
				</span>
				<span className="h-px flex-1 bg-border-default" />
			</button>
			{open ? (
				<div className="tr-text-reading text-text-muted">
					<Markdown text={summary} />
				</div>
			) : null}
		</div>
	);
}

function ErrorTurn({
	text,
	failure,
	onTryAgain,
}: {
	text: string;
	failure?: AssistantFailure | undefined;
	onTryAgain?: (() => void) | undefined;
}) {
	const t = useT();
	const actions = useChatActions();
	const openProviderSettings = actions?.openProviderSettings;
	const limit = subscriptionLimit({ text, failure });
	const disableServerFallback =
		onTryAgain && fallbacksRejected({ text, failure }) ? actions?.disableServerFallback : undefined;
	const [repair, setRepair] = useState<"idle" | "pending" | "failed">("idle");
	const runRepair = () => {
		if (!disableServerFallback) return;
		setRepair("pending");
		disableServerFallback().then(
			() => setRepair("idle"),
			() => setRepair("failed"),
		);
	};
	return (
		<div
			data-testid="chat-message"
			data-role="error"
			className="flex flex-col gap-8 rounded-sm border border-feedback-error-muted bg-container-elevated-bg px-12 py-8 text-text-default tr-text-ui"
		>
			<div className="flex items-start gap-8">
				<CircleAlert className="mt-2 size-12 shrink-0 text-feedback-error" aria-hidden />
				<span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
					{errorTurnText(t, { text, failure })}
				</span>
			</div>
			{limit ? (
				<div className="flex flex-wrap items-center justify-end gap-x-16 gap-y-4">
					<NoticeLink href={limit.url}>{t(limit.label)}</NoticeLink>
					{openProviderSettings ? (
						<Button
							variant="outline"
							size="m"
							data-testid="agent-open-provider-settings"
							onClick={openProviderSettings}
						>
							{t("chat.failure.openProviderSettings")}
						</Button>
					) : null}
				</div>
			) : disableServerFallback ? (
				<div className="flex flex-wrap items-center justify-end gap-x-16 gap-y-4">
					{repair === "failed" ? (
						<span role="alert" className="min-w-0 flex-1 text-feedback-error">
							{t("chat.failure.disableFallbackFailed")}
						</span>
					) : null}
					<Button
						variant="outline"
						size="m"
						iconLeft={RotateCw}
						loading={repair === "pending"}
						data-testid="agent-disable-fallback"
						onClick={runRepair}
					>
						{t("chat.failure.disableFallback")}
					</Button>
				</div>
			) : onTryAgain ? (
				<div className="flex justify-end">
					<Button
						variant="outline"
						size="m"
						iconLeft={RotateCw}
						data-testid="agent-try-again"
						onClick={onTryAgain}
					>
						{t("chat.turn.tryAgain")}
					</Button>
				</div>
			) : null}
		</div>
	);
}

function CompactionNotice({
	status,
	detail,
	tokensBefore,
	tokensAfter,
	resuming,
}: CompactionState) {
	const t = useT();
	if (status === "failed") {
		return (
			<div
				data-testid="compaction-notice"
				data-status="failed"
				className="flex items-start gap-8 rounded-sm border border-feedback-error-muted bg-container-elevated-bg px-12 py-8 text-text-default tr-text-ui"
			>
				<CircleAlert className="mt-2 size-12 shrink-0 text-feedback-error" aria-hidden />
				<span className="min-w-0 whitespace-pre-wrap break-words">
					{detail || t("chat.compaction.failed")}
				</span>
			</div>
		);
	}
	const label =
		status === "running"
			? t("chat.compaction.running")
			: status === "cancelled"
				? t("chat.compaction.cancelled")
				: resuming
					? t("chat.compaction.resuming")
					: t("chat.compaction.done");
	const tokens =
		tokensBefore != null && tokensAfter != null
			? t("chat.compaction.tokensChange", {
					before: formatTokens(tokensBefore),
					after: formatTokens(tokensAfter),
				})
			: null;
	return (
		<div
			data-testid="compaction-notice"
			data-status={status}
			className="flex items-center justify-center gap-8 text-text-muted tr-text-metadata"
		>
			{status === "running" ? (
				<RotateCw className="size-12 shrink-0 animate-spin" />
			) : (
				<FoldVertical className="size-12 shrink-0" />
			)}
			<span>{label}</span>
			{tokens ? <span>({tokens})</span> : null}
		</div>
	);
}

function RetryIndicator({
	source,
	attempt,
	maxAttempts,
	delayMs,
}: {
	source: "turn" | "summarization";
	attempt: number;
	maxAttempts: number;
	delayMs: number;
}) {
	const t = useT();
	const [draining, setDraining] = useState(false);
	useEffect(() => {
		const raf = requestAnimationFrame(() => setDraining(true));
		return () => cancelAnimationFrame(raf);
	}, []);

	return (
		<div
			data-testid="retry-indicator"
			data-source={source}
			className="flex flex-col gap-4 rounded-sm border border-border-default bg-container-elevated-bg px-8 py-4 text-text-muted tr-text-metadata"
		>
			<span className="flex items-center gap-4">
				<RotateCw className="size-12 shrink-0" />
				{source === "summarization"
					? t("chat.retry.summarization", { attempt, max: maxAttempts })
					: t("chat.retry.turn", { attempt, max: maxAttempts })}
			</span>
			<div className="h-4 w-full overflow-hidden rounded-full bg-border-default">
				<div
					className={`h-full bg-primary transition-[width] ease-linear ${draining ? "w-0" : "w-full"}`}
					style={{ transitionDuration: `${delayMs}ms` }}
				/>
			</div>
		</div>
	);
}

function FileDiffGlyph({ className }: { className?: string | undefined }) {
	return <CustomIcon name="file-diff-line" className={cn("size-12 shrink-0", className)} />;
}

export type DividerReveal = "specs" | "changes" | "artifacts";

interface ArtifactGroup {
	id: "specs" | "files" | "artifacts";
	display?: (path: string) => string;
	icon: typeof FileText | ((props: { className?: string | undefined }) => ReactNode);
	paths: string[];
	label: (count: number) => string;
	expanded: boolean;
	onOpen: (path: string) => void;
	reveal: () => void;
	stats?: ReadonlyMap<string, { added: number; removed: number }>;
}

const WorkingStack = withIconClass(Stack, "motion-safe:animate-working");

const FOOTER_ITEM = "flex shrink-0 items-center gap-4 whitespace-nowrap";

function ArtifactChip({
	group,
	listId,
	onSelect,
}: {
	group: ArtifactGroup;
	listId: string;
	onSelect: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
	const { id, icon: Icon, paths, label, expanded, reveal } = group;
	return (
		<InlineButton
			iconLeft={Icon}
			iconRight={expanded ? ChevronDown : ChevronRight}
			data-testid={`turn-divider-${id}`}
			data-expanded={expanded ? true : undefined}
			aria-expanded={expanded}
			selected={expanded}
			aria-controls={expanded ? listId : undefined}
			onClick={(event) => {
				if (!expanded) reveal();
				onSelect(event);
			}}
		>
			{label(paths.length)}
		</InlineButton>
	);
}

function ArtifactList({
	group,
	listId,
	workspaceRoot,
}: {
	group: ArtifactGroup;
	listId: string;
	workspaceRoot?: string | undefined;
}) {
	const { id, icon: Icon, paths, onOpen, stats } = group;
	const testid = `turn-divider-${id}`;
	return (
		<ul id={listId} data-testid={`${testid}-list`} className="flex flex-col">
			{paths.map((path) => {
				const stat = stats?.get(path);
				return (
					<li key={path}>
						<button
							type="button"
							data-testid={`${testid}-list-item`}
							onClick={() => onOpen(path)}
							title={path}
							className="flex w-full items-center gap-4 rounded-sm px-4 py-2 text-left hover:bg-control-bg-hovered"
						>
							<Icon className="size-12 shrink-0 text-text-muted" />
							<span className="min-w-0 flex-1 truncate text-text-muted">
								{group.display ? group.display(path) : projectRelativePath(path, workspaceRoot)}
							</span>
							{stat ? (
								<span className="shrink-0 tabular-nums">
									<span className="text-feedback-success">+{stat.added}</span>{" "}
									<span className="text-feedback-error">−{stat.removed}</span>
								</span>
							) : null}
						</button>
					</li>
				);
			})}
		</ul>
	);
}

const ROUND_STATUS = {
	done: { icon: Check, label: "chat.divider.done", timedLabel: "chat.divider.doneIn" },
	stopped: {
		icon: StopCircle,
		label: "chat.divider.stopped",
		timedLabel: "chat.divider.stoppedAfter",
	},
	error: { icon: CircleAlert, label: null, timedLabel: "chat.divider.errorAfter" },
} as const;

export function roundStatus(
	t: Translator,
	outcome: TurnDividerData["outcome"],
	elapsed: string | null,
) {
	if (!outcome) return elapsed ? { outcome, icon: Clock, text: elapsed } : null;
	const { icon, label, timedLabel } = ROUND_STATUS[outcome];
	const text = elapsed ? t(timedLabel, { elapsed }) : label && t(label);
	return text ? { outcome, icon, text } : null;
}

function RoundStatus({ status }: { status: NonNullable<ReturnType<typeof roundStatus>> }) {
	const { outcome, icon: Icon, text } = status;
	return (
		<span
			data-testid={outcome ? "turn-divider-status" : undefined}
			data-outcome={outcome ?? undefined}
			className={cn(FOOTER_ITEM, outcome === "error" && "text-feedback-error")}
		>
			<Icon className="size-12 shrink-0" aria-hidden />
			{text}
		</span>
	);
}

export interface StillRunning {
	count: number;
	onOpen: (opener: HTMLElement) => void;
}

export function TurnDivider({
	id,
	data,
	workspaceRoot,
	onOpenSpec,
	onOpenChange,
	onOpenArtifact,
	onReviewTurn,
	onReveal,
	stillRunning,
}: {
	id: string;
	data: TurnDividerData;
	workspaceRoot?: string | undefined;
	onOpenSpec: (path: string) => void;
	onOpenChange: (path: string) => void;
	onOpenArtifact: (path: string) => void;
	onReviewTurn?: ((scope: GitDiffScope) => void) | undefined;
	onReveal: (tab: DividerReveal) => void;
	stillRunning?: StillRunning | undefined;
}) {
	const t = useT();
	const { outcome, elapsedMs, toolCount, specs, changedFiles, artifacts, receipt, undelegated } =
		data;
	const notice =
		undelegated && undelegated.length > 0 ? (
			<p
				data-testid="mention-undelegated"
				className="text-center text-text-subtle tr-text-metadata"
			>
				{t("chat.mentions.undelegated", {
					count: undelegated.length,
					tags: new Intl.ListFormat(localeOf(t), { type: "conjunction" }).format(
						undelegated.map((mention) => `@${mention.token}`),
					),
				})}
			</p>
		) : null;
	const artifactLabels = new Map(artifacts.map((artifact) => [artifact.path, artifact.label]));
	const [selected, select] = useSelection(`${id}:artifacts`);
	const stats = receipt
		? new Map(
				receipt.changes.map((change) => [
					change.path,
					{ added: change.added ?? 0, removed: change.removed ?? 0 },
				]),
			)
		: undefined;
	const counted = new Set(changedFiles);
	const totals = receipt
		? receipt.changes
				.filter((change) => counted.has(change.path))
				.reduce(
					(sum, change) => ({
						added: sum.added + (change.added ?? 0),
						removed: sum.removed + (change.removed ?? 0),
					}),
					{ added: 0, removed: 0 },
				)
		: null;
	const allGroups: ArtifactGroup[] = [
		{
			id: "specs",
			icon: FileText,
			paths: specs,
			label: (n) => t("chat.divider.specs", { count: n }),
			expanded: selected === "specs",
			onOpen: onOpenSpec,
			reveal: () => onReveal("specs"),
		},
		{
			id: "files",
			icon: FileDiffGlyph,
			paths: changedFiles,
			label: (n) =>
				totals
					? t("chat.divider.filesChangedWithTotals", {
							count: n,
							added: totals.added,
							removed: totals.removed,
						})
					: t("chat.divider.filesChanged", { count: n }),
			expanded: selected === "files",
			onOpen: onOpenChange,
			reveal: () => onReveal("changes"),
			...(stats ? { stats } : {}),
		},
		{
			id: "artifacts",
			icon: Shapes,
			paths: artifacts.map((artifact) => artifact.path),
			label: (n) => t("chat.divider.artifacts", { count: n }),
			expanded: selected === "artifacts",
			onOpen: onOpenArtifact,
			reveal: () => onReveal("artifacts"),
			display: (path) => artifactLabels.get(path) ?? path,
		},
	];
	const groups = allGroups.filter((group) => group.paths.length > 0);
	const running = stillRunning && stillRunning.count > 0 ? stillRunning : null;

	const elapsed = elapsedMs != null && elapsedMs >= 1000 ? formatElapsed(t, elapsedMs) : null;
	const status = roundStatus(t, outcome, elapsed);
	if (!status && toolCount === 0 && groups.length === 0 && !running) {
		return notice ? (
			<div className="my-4 flex flex-col gap-4">
				<div data-testid="turn-divider" className="h-px bg-border-muted" />
				{notice}
			</div>
		) : (
			<div data-testid="turn-divider" className="my-4 h-px bg-border-muted" />
		);
	}
	return (
		<div
			data-testid="turn-divider"
			data-chat-fold-root
			className="my-4 flex flex-col gap-4 text-text-muted tr-text-metadata"
		>
			<div className="flex items-center gap-8">
				<span className="h-px min-w-0 flex-1 bg-border-muted" />
				<div className="flex min-w-0 flex-wrap items-center justify-center gap-x-8 gap-y-4">
					{status ? <RoundStatus status={status} /> : null}
					{toolCount > 0 ? (
						<span className={FOOTER_ITEM}>
							<Wrench className="size-12 shrink-0" />
							{t("chat.divider.toolCalls", { count: toolCount })}
						</span>
					) : null}
					{groups.map((group) => (
						<ArtifactChip
							key={group.id}
							group={group}
							listId={`${id}-${group.id}-list`}
							onSelect={(event) => select(group.id, event)}
						/>
					))}
					{receipt && onReviewTurn ? (
						<InlineButton
							iconLeft={Eye}
							data-testid="turn-divider-review"
							onClick={() => onReviewTurn(receipt.scope)}
						>
							{t("chat.divider.reviewTurn")}
						</InlineButton>
					) : null}
					{running ? (
						<InlineButton
							iconLeft={WorkingStack}
							data-testid="turn-divider-running"
							data-resources-opener=""
							onClick={(event) => running.onOpen(event.currentTarget)}
						>
							{t("chat.divider.stillRunning", { count: running.count })}
						</InlineButton>
					) : null}
				</div>
				<span className="h-px min-w-0 flex-1 bg-border-muted" />
			</div>
			{groups
				.filter((group) => group.expanded)
				.map((group) => (
					<ArtifactList
						key={group.id}
						group={group}
						listId={`${id}-${group.id}-list`}
						workspaceRoot={workspaceRoot}
					/>
				))}
			{notice}
		</div>
	);
}
