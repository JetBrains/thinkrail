import {
	type PromptHit,
	type QueueLane,
	type ResourceKind,
	SESSION_REWIND_PROTOCOL_VERSION,
	type SessionQueueContent,
	type SubagentResourceSummary,
	sameModel,
	type TemplateInfo,
	type ThinkingLevel,
	withAttachedFiles,
} from "@thinkrail/contracts";
import { t as translate, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { focusAndReveal } from "@thinkrail/ui/focus";
import {
	useCallback,
	useEffect,
	useInsertionEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useNow } from "@/components/useNow";
import type { ChatAction } from "@/lib";
import {
	type ParsedTemplate,
	slashArgument,
	templateToSlashCommand,
	useTemplateCommandPicker,
} from "@/prompt";
import {
	EMPTY_RUNTIME,
	isChatWorkspace,
	type PromptFile,
	SettingsSection,
	selectCanRenameChat,
	selectCatalogModel,
	selectChatPersisted,
	selectComposerFocusRequested,
	selectPickerModels,
	selectQuestionMayClaimFocus,
	selectRewindBlocked,
	selectSkillsStale,
	selectSupportsMcp,
	selectSupportsServerFallbackRepair,
	selectWorkspaceById,
	toast,
	useAppStore,
	workspaceName,
} from "@/store";
import {
	attachmentFailureText,
	errorText,
	getTransport,
	hostUrl,
	supportsChatAttachments,
	uploadPromptFiles,
	watchMcpWorkspace,
	wsErrorCode,
} from "@/transport";
import { withRestoredDraft } from "./attachments";
import type { ResultTarget } from "./ChatActions";
import { ChatHeader } from "./ChatHeader";
import { ChatMediaContext } from "./ChatImage";
import ChatTranscript, { type ChatTranscriptHandle } from "./ChatTranscript";
import {
	Composer,
	type ComposerHandle,
	type ComposerSubmitDisposition,
	type ComposerUpload,
	type MentionCandidate,
	type SubmitBehavior,
} from "./Composer";
import { compactChat } from "./compaction";
import { deriveComposerSuggestions } from "./composerSuggestions";
import { DEFAULT_DOCK_FOLD, type DockFold, dockCollapsed, withDockCollapsed } from "./dockFold";
import { ExtraUsageNotice } from "./ExtraUsageNotice";
import { mentionLookup, type OpenChatFile } from "./fileTargets";
import { HistoryOverlay } from "./HistoryOverlay";
import { awaitingToolCallIdOf } from "./interactionState";
import { McpServerDetail } from "./McpServerDetail";
import { parseModelRef, RunModelLabel } from "./ModelEffortLabel";
import type { ModelSelection } from "./ModelEffortPicker";
import {
	compactSubmissionError,
	mergeNativeChatCommands,
	parseNativeChatCommand,
	prepareNameChatCommand,
} from "./nativeCommands";
import type { PromptImagesOwner } from "./promptImages";
import { isPullRequestArgumentComplete } from "./pullRequestArguments";
import { usePullRequestCompletion } from "./pullRequestCompletion";
import { QueueStrip } from "./QueueStrip";
import { RepeatHintSlot } from "./RepeatHintSlot";
import { RewindDialog, type RewindTarget } from "./RewindDialog";
import { deriveRecentPrompts } from "./recentPrompts";
import {
	CommandLogView,
	mcpResourceId,
	newestResourceId,
	ResourcesAttention,
	ResourcesButton,
	ResourcesDock,
	ResourcesInspector,
} from "./resources";
import { SkillsDialog } from "./SkillsDialog";
import { SubagentTranscriptDialog, SubagentTranscriptPane } from "./SubagentTranscriptDialog";
import { SuggestionChips, type SuggestionShortcut } from "./SuggestionChips";
import { TemplateEditorDialog } from "./TemplateEditorDialog";
import { useToolRegistry } from "./toolRegistry";
import { useChatResources, useCommandLog } from "./useChatResources";
import { useModelCatalog } from "./useModelCatalog";
import { useModelPreferences } from "./useModelPreferences";
import type { SentPrompt } from "./useRepeatHint";
import { useSessionStats } from "./useSessionStats";
import "./tools/register";
import type { ChatAttachment } from "./types";
import { useHistorySearch } from "./useHistorySearch";

const TRY_AGAIN_PROMPT = "Try again.";
const NOTHING_EXPANDED: Partial<Record<ResourceKind, boolean>> = {};

function renderSubagentModel({ model, thinkingLevel }: SubagentResourceSummary) {
	return <RunModelLabel model={model} thinkingLevel={thinkingLevel} />;
}

const FOCUS_CLAIM = "[data-focus-claim]";

const NO_CHAT_ACTIONS: readonly ChatAction[] = [];

export default function ChatView({
	sessionId,
	workspaceId,
	onOpenFile,
	landingChord,
	suggestionShortcuts,
	chatActions = NO_CHAT_ACTIONS,
	prepareRewind,
}: {
	sessionId: string;
	workspaceId: string;
	onOpenFile?: OpenChatFile | undefined;
	landingChord: string;
	suggestionShortcuts: readonly SuggestionShortcut[];
	chatActions?: readonly ChatAction[];
	prepareRewind: (entryId: string) => Promise<() => Promise<boolean>>;
}) {
	const t = useT();
	const sessionExists = useAppStore((s) => s.sessions[sessionId] !== undefined);
	const isStreaming = useAppStore((s) => s.sessions[sessionId]?.isStreaming ?? false);
	const awaitingResponse = useAppStore(
		(s) => awaitingToolCallIdOf(s.sessions[sessionId]?.hostState ?? null) != null,
	);
	const draft = useAppStore((s) => s.sessions[sessionId]?.draft ?? "");
	const composerEdit = useAppStore((s) => s.sessions[sessionId]?.composerEdit ?? null);
	const imageDraft = useAppStore(
		(s) => s.sessions[sessionId]?.promptImages ?? EMPTY_RUNTIME.promptImages,
	);
	const acceptsFiles = useAppStore((s) => supportsChatAttachments(s.protocolVersion));
	const imageOwner = useMemo<PromptImagesOwner>(
		() => ({
			state: imageDraft,
			read: () =>
				useAppStore.getState().sessions[sessionId]?.promptImages ?? EMPTY_RUNTIME.promptImages,
			update: (change) => useAppStore.getState().updateChatPromptImages(sessionId, change),
		}),
		[imageDraft, sessionId],
	);
	const queue = useAppStore((s) => s.sessions[sessionId]?.queue ?? EMPTY_RUNTIME.queue);
	const toolRegistry = useToolRegistry();
	const suggestions = useAppStore(
		useShallow((s) =>
			deriveComposerSuggestions(s.sessions[sessionId], s.disabledExtensions, toolRegistry),
		),
	);
	const sessionModel = useAppStore((s) => s.sessions[sessionId]?.model ?? null);
	const thinkingLevel = useAppStore(
		(s) => s.sessions[sessionId]?.thinkingLevel ?? EMPTY_RUNTIME.thinkingLevel,
	);
	const extUiStatus = useAppStore(
		(s) => s.sessions[sessionId]?.extUiStatus ?? EMPTY_RUNTIME.extUiStatus,
	);
	const extUiWidget = useAppStore(
		(s) => s.sessions[sessionId]?.extUiWidget ?? EMPTY_RUNTIME.extUiWidget,
	);
	const notice = useAppStore((s) => s.sessions[sessionId]?.notice ?? null);
	const [disablingNotice, setDisablingNotice] = useState(false);
	const commands = useAppStore((s) => s.sessions[sessionId]?.commands ?? EMPTY_RUNTIME.commands);
	const stats = useAppStore((s) => s.sessions[sessionId]?.stats ?? null);
	const statsRefreshTick = useAppStore((s) => s.sessions[sessionId]?.statsRefreshTick ?? 0);
	const syncedConnectionGeneration = useAppStore(
		(s) => s.sessions[sessionId]?.syncedConnectionGeneration ?? 0,
	);
	const recentPrompts = useAppStore(
		useShallow((s) => deriveRecentPrompts(s.sessions[sessionId]?.turns ?? [])),
	);

	const status = useAppStore((s) => s.status);
	const connectionGeneration = useAppStore((s) => s.connectionGeneration);
	const canRenameChat = useAppStore(selectCanRenameChat);
	const supportsMcp = useAppStore(selectSupportsMcp);
	const supportsFallbackRepair = useAppStore(selectSupportsServerFallbackRepair);
	const hostSupportsRewind = useAppStore(
		(s) => (s.protocolVersion ?? 0) >= SESSION_REWIND_PROTOCOL_VERSION,
	);
	const [rewindTarget, setRewindTarget] = useState<RewindTarget | null | undefined>();
	const loadRewindPoints = useCallback(
		() => getTransport().request("session.rewindPoints", { workspaceId, sessionId }),
		[workspaceId, sessionId],
	);
	const composerGrowthLimit = useAppStore((state) => state.composerGrowthLimit);
	const questionPanelHeight = useAppStore((state) => state.questionPanelHeight);
	const [dockTarget, setDockTarget] = useState<HTMLDivElement | null>(null);
	const chatLineWidth = useAppStore((state) => state.chatLineWidth);
	const chatLineWidthBounded = useAppStore((state) => state.chatLineWidthBounded);
	const chatMessageOrder = useAppStore((state) => state.chatMessageOrder);
	const {
		models: allModels,
		refreshing: modelsRefreshing,
		refresh: onRefreshModels,
	} = useModelCatalog();
	const hiddenModels = useAppStore((s) => s.hiddenModels);
	const visibleModels = useMemo(
		() => selectPickerModels(allModels, hiddenModels, []),
		[allModels, hiddenModels],
	);
	const models = useMemo(
		() => selectPickerModels(allModels, hiddenModels, [sessionModel]),
		[allModels, hiddenModels, sessionModel],
	);
	const modelPreferences = useModelPreferences(visibleModels);
	const projectId = useAppStore(
		(s) =>
			Object.values(s.workspaces)
				.flat()
				.find((w) => w.id === workspaceId)?.projectId,
	);
	const repositoryProjectId = useAppStore((s) => {
		const workspace = selectWorkspaceById(s, workspaceId);
		return workspace && !isChatWorkspace(workspace) ? workspace.projectId : null;
	});
	const [skillsOpen, setSkillsOpen] = useState(false);
	const skillsStale = useAppStore((s) => selectSkillsStale(s, workspaceId, sessionId));
	const persisted = useAppStore((s) => selectChatPersisted(s, workspaceId, sessionId));
	const headerLinks = useMemo(
		() =>
			persisted
				? chatActions.map(({ id, label, run, badge }) => ({
						id,
						label,
						onOpen: () => run({ workspaceId, sessionId }),
						badge,
					}))
				: [],
		[chatActions, persisted, sessionId, workspaceId],
	);
	const workspaceRoot = useAppStore(
		(s) => selectWorkspaceById(s, workspaceId)?.worktreePath ?? undefined,
	);
	const workspaces = useAppStore((s) => s.workspaces);
	const workspaceNames = useMemo(() => {
		const map: Record<string, string> = {};
		for (const list of Object.values(workspaces)) {
			for (const w of list) map[w.id] = workspaceName(t, w);
		}
		return map;
	}, [t, workspaces]);

	const currentModel = selectCatalogModel(models, sessionModel) ?? sessionModel;
	useSessionStats({
		sessionId,
		statsRefreshTick,
		syncedConnectionGeneration,
		status,
		connectionGeneration,
		enabled: sessionExists,
	});

	const [mentionQuery, setMentionQuery] = useState<string | null>(null);
	const [mentionCandidates, setMentionCandidates] = useState<MentionCandidate[]>([]);
	const [slashActive, setSlashActive] = useState(false);
	const [templates, setTemplates] = useState<TemplateInfo[]>([]);
	const [templatesEmpty, setTemplatesEmpty] = useState(false);
	const [saveAsTemplateHit, setSaveAsTemplateHit] = useState<PromptHit | null>(null);
	const [transcriptSelection, setTranscriptSelection] = useState<{
		workspaceId: string;
		sessionId: string;
		childSessionId: string;
	} | null>(null);
	const transcriptChildId =
		transcriptSelection?.workspaceId === workspaceId && transcriptSelection.sessionId === sessionId
			? transcriptSelection.childSessionId
			: null;
	const setTranscriptChildId = useCallback(
		(childSessionId: string | null) =>
			setTranscriptSelection(childSessionId ? { workspaceId, sessionId, childSessionId } : null),
		[workspaceId, sessionId],
	);
	const composerRef = useRef<ComposerHandle>(null);
	const transcriptRef = useRef<ChatTranscriptHandle>(null);
	const resources = useChatResources(workspaceId, sessionId);
	const resourcesTrigger = useRef<HTMLButtonElement>(null);
	const [dockedToolCallId, setDockedToolCallId] = useState<string | null>(null);
	const [dockFoldState, setDockFoldState] = useState<{
		workspaceId: string;
		sessionId: string;
		fold: DockFold;
	} | null>(null);
	const dockFold =
		dockFoldState?.workspaceId === workspaceId && dockFoldState.sessionId === sessionId
			? dockFoldState.fold
			: DEFAULT_DOCK_FOLD;
	const setDockCollapsed = (collapsed: boolean) =>
		setDockFoldState({
			workspaceId,
			sessionId,
			fold: withDockCollapsed(dockFold, dockedToolCallId, collapsed),
		});
	const [stopAllOpen, setStopAllOpen] = useState(false);
	const [inspector, setInspector] = useState<{
		workspaceId: string;
		sessionId: string;
		open: boolean;
		selectedId: string | null;
		expanded: Partial<Record<ResourceKind, boolean>>;
	} | null>(null);
	const inspectorOpen =
		inspector?.workspaceId === workspaceId && inspector.sessionId === sessionId && inspector.open;
	const inspectorSelectedId =
		inspector?.workspaceId === workspaceId && inspector.sessionId === sessionId
			? inspector.selectedId
			: null;
	const inspectorExpanded =
		inspector?.workspaceId === workspaceId && inspector.sessionId === sessionId
			? inspector.expanded
			: NOTHING_EXPANDED;
	const openInspector = useCallback(
		(selectedId?: string) =>
			setInspector((previous) => ({
				workspaceId,
				sessionId,
				open: true,
				selectedId:
					selectedId ??
					(previous?.workspaceId === workspaceId && previous.sessionId === sessionId
						? previous.selectedId
						: null),
				expanded: NOTHING_EXPANDED,
			})),
		[workspaceId, sessionId],
	);
	const setFinishedExpanded = useCallback(
		(kind: ResourceKind, expanded: boolean) =>
			setInspector((previous) =>
				previous?.workspaceId === workspaceId && previous.sessionId === sessionId
					? { ...previous, expanded: { ...previous.expanded, [kind]: expanded } }
					: previous,
			),
		[workspaceId, sessionId],
	);
	const openFinished = () =>
		openInspector(
			newestResourceId(resources.groups.finishedCommands, resources.groups.finishedSubagents) ??
				undefined,
		);
	const setInspectorOpen = useCallback(
		(open: boolean) => {
			if (open) openInspector();
			else setInspector((previous) => (previous ? { ...previous, open: false } : previous));
		},
		[openInspector],
	);
	const selectResource = useCallback(
		(selectedId: string) =>
			setInspector((previous) =>
				previous?.workspaceId === workspaceId && previous.sessionId === sessionId
					? { ...previous, selectedId }
					: { workspaceId, sessionId, open: true, selectedId, expanded: NOTHING_EXPANDED },
			),
		[workspaceId, sessionId],
	);
	const selectedCommandId =
		inspectorOpen &&
		inspectorSelectedId &&
		[...resources.groups.commands, ...resources.groups.finishedCommands].some(
			(command) => command.id === inspectorSelectedId,
		)
			? inspectorSelectedId
			: null;
	const selectedSubagentId =
		inspectorOpen &&
		inspectorSelectedId &&
		[...resources.groups.subagents, ...resources.groups.finishedSubagents].some(
			(child) => child.childSessionId === inspectorSelectedId,
		)
			? inspectorSelectedId
			: null;
	const selectedMcpServer =
		inspectorOpen && inspectorSelectedId
			? (resources.groups.mcpServers?.find(
					(server) => mcpResourceId(server.name) === inspectorSelectedId,
				)?.name ?? null)
			: null;
	const commandLog = useCommandLog(workspaceId, sessionId, selectedCommandId);
	const now = useNow();
	const returnToResources = (event: Event) => {
		event.preventDefault();
		if (resourcesTrigger.current) resourcesTrigger.current.focus();
		else composerRef.current?.refocus();
	};
	useEffect(() => {
		if (!resources.knownUnsupported) return;
		setInspector(null);
		setStopAllOpen(false);
	}, [resources.knownUnsupported]);
	const watchesMcp = inspectorOpen && !!resources.groups.mcpServers?.length;
	useEffect(
		() => (watchesMcp && connectionGeneration > 0 ? watchMcpWorkspace(workspaceId) : undefined),
		[watchesMcp, workspaceId, connectionGeneration],
	);
	const openMcpSettings = useCallback(
		() => useAppStore.getState().openSettings(SettingsSection.Mcp),
		[],
	);
	const openProviderSettings = useCallback(
		() => useAppStore.getState().openSettings(SettingsSection.Providers),
		[],
	);
	const findModel = useCallback(
		(ref: string) => selectCatalogModel(allModels, parseModelRef(ref)),
		[allModels],
	);
	const readMcpOutput = useCallback(
		(toolCallId: string) =>
			getTransport().request("mcp.readOutput", { workspaceId, sessionId, toolCallId }),
		[workspaceId, sessionId],
	);

	const resultOpener = useMemo(() => {
		const { commands, finishedCommands, subagents, finishedSubagents } = resources.groups;
		const commandIds = new Set(
			resources.visible ? [...commands, ...finishedCommands].map((command) => command.id) : [],
		);
		const subagentIds = new Set(
			resources.visible
				? [...subagents, ...finishedSubagents].map((child) => child.childSessionId)
				: [],
		);
		return (target: ResultTarget): (() => void) | undefined => {
			if (target.kind === "command")
				return commandIds.has(target.id) ? () => openInspector(target.id) : undefined;
			const { childSessionId } = target;
			return subagentIds.has(childSessionId)
				? () => openInspector(childSessionId)
				: () => setTranscriptChildId(childSessionId);
		};
	}, [resources.visible, resources.groups, openInspector, setTranscriptChildId]);

	const stillRunning = useMemo(
		() =>
			resources.visible && resources.authoritative && resources.groups.activeCount > 0
				? { count: resources.groups.activeCount, onOpen: () => openInspector() }
				: undefined,
		[resources.visible, resources.authoritative, resources.groups.activeCount, openInspector],
	);

	const [chatRoot, setChatRoot] = useState<HTMLDivElement | null>(null);
	const chatViewRef = useCallback(
		(element: HTMLDivElement | null) => {
			setChatRoot(element);
			if (element) {
				element.style.setProperty(
					"--chat-transcript-width",
					`calc(${chatLineWidth}ch + 2 * var(--chat-gutter))`,
				);
				element.style.setProperty("--question-panel-height", String(questionPanelHeight));
			}
		},
		[chatLineWidth, questionPanelHeight],
	);

	const {
		state: historyState,
		openOverlay,
		close: closeHistory,
		setQuery,
		cycleScope,
		setScope,
		toggleStage,
		moveSelection,
		openMessage,
	} = useHistorySearch(sessionId, workspaceId, projectId);
	useEffect(() => {
		useAppStore.getState().setChatObscured(sessionId, historyState.open);
		return () => useAppStore.getState().setChatObscured(sessionId, false);
	}, [historyState.open, sessionId]);

	const refreshCommands = useCallback(() => {
		getTransport()
			.request("session.getCommands", { sessionId })
			.then((c) => useAppStore.getState().setCommands(sessionId, c))
			.catch(() => {});
	}, [sessionId]);
	useEffect(() => refreshCommands(), [refreshCommands]);
	const [lastSent, setLastSent] = useState<SentPrompt | null>(null);
	const repeatLocation = useMemo(() => ({ sessionId, workspaceId }), [sessionId, workspaceId]);

	useEffect(() => {
		if (!slashActive) return;
		let cancelled = false;
		getTransport()
			.request("template.list", { workspaceId })
			.then((res) => {
				if (cancelled) return;
				setTemplates(res.templates);
				setTemplatesEmpty(res.templates.length === 0);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [slashActive, workspaceId]);

	const supportsRewind = hostSupportsRewind && repositoryProjectId !== null;
	const rewindBlocked = useAppStore((s) => selectRewindBlocked(s, sessionId));
	const canRewind = supportsRewind && status === "connected" && !rewindBlocked;
	const prArgument = slashArgument(draft, commands);
	const pullRequests = usePullRequestCompletion(
		repositoryProjectId,
		prArgument?.command.argumentCompletion === "pull-request" &&
			!isPullRequestArgumentComplete(prArgument.query)
			? prArgument.query
			: null,
	);

	const mergedCommands = useMemo(
		() =>
			mergeNativeChatCommands(
				t,
				[
					...commands.filter((command) => command.source !== "prompt"),
					...templates.map(templateToSlashCommand),
				],
				canRenameChat,
				supportsRewind,
			),
		[canRenameChat, commands, supportsRewind, t, templates],
	);

	useEffect(() => {
		if (mentionQuery === null) {
			setMentionCandidates([]);
			return;
		}
		const { dir, prefix } = mentionLookup(mentionQuery);
		let cancelled = false;
		const timer = setTimeout(() => {
			getTransport()
				.request("fs.readDir", { workspaceId, path: dir })
				.then((nodes) => {
					if (cancelled) return;
					setMentionCandidates(
						nodes
							.filter((n) => n.name.toLowerCase().startsWith(prefix))
							.slice(0, 12)
							.map((n) => ({ path: n.path, name: n.name, kind: n.kind })),
					);
				})
				.catch(() => {
					if (!cancelled) setMentionCandidates([]);
				});
		}, 120);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [mentionQuery, workspaceId]);

	const onMentionQuery = useCallback((q: string | null) => setMentionQuery(q), []);

	const liveRuntime = () => useAppStore.getState().sessions[sessionId];
	const pairSelection = useRef(0);

	const requestLevel = useCallback(
		(level: ThinkingLevel, previous: ThinkingLevel) =>
			getTransport()
				.request("session.setThinkingLevel", { sessionId, level })
				.catch((error: unknown) => {
					if (useAppStore.getState().sessions[sessionId]?.thinkingLevel === level) {
						useAppStore.getState().setThinkingLevel(sessionId, previous);
					}
					toast.error(errorText(error), translate("chat.view.effortChangeFailed"));
				}),
		[sessionId],
	);

	useEffect(() => {
		if (!currentModel || currentModel.thinkingLevels.includes(thinkingLevel)) return;
		let cancelled = false;
		getTransport()
			.request("model.clampThinking", {
				provider: currentModel.provider,
				id: currentModel.id,
				level: thinkingLevel,
			})
			.then((clamped) => {
				if (cancelled || clamped.level === thinkingLevel) return;
				pairSelection.current += 1;
				useAppStore.getState().setThinkingLevel(sessionId, clamped.level);
				return requestLevel(clamped.level, thinkingLevel);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [currentModel, thinkingLevel, sessionId, requestLevel]);

	const onSelectThinking = (level: ThinkingLevel) => {
		if (level === thinkingLevel) return;
		pairSelection.current += 1;
		useAppStore.getState().setThinkingLevel(sessionId, level);
		void requestLevel(level, thinkingLevel);
	};

	const onSelectModel = ({ model, level }: ModelSelection) => {
		if (sameModel(model, currentModel)) {
			if (level) onSelectThinking(level);
			return;
		}
		const previous = { model: sessionModel, level: thinkingLevel };
		const selection = ++pairSelection.current;
		const superseded = () => selection !== pairSelection.current;
		useAppStore.getState().setCurrentModel(sessionId, model);
		if (level) useAppStore.getState().setThinkingLevel(sessionId, level);
		void getTransport()
			.request("session.setModel", { sessionId, model })
			.then(
				() => (level && !superseded() ? requestLevel(level, previous.level) : undefined),
				(error: unknown) => {
					if (sameModel(liveRuntime()?.model, model)) {
						if (previous.model) useAppStore.getState().setCurrentModel(sessionId, previous.model);
						if (level && !superseded()) {
							useAppStore.getState().setThinkingLevel(sessionId, previous.level);
						}
					}
					toast.error(
						errorText(error),
						translate("chat.view.modelSwitchFailed", { model: model.name }),
					);
				},
			)
			.then(() => useAppStore.getState().invalidateSessionStats(sessionId));
	};

	const readDraft = () => useAppStore.getState().sessions[sessionId]?.draft ?? "";

	const restoreTextToDraft = (text: string) => {
		if (!text.trim()) return;
		useAppStore.getState().setChatDraft(sessionId, withRestoredDraft(text, readDraft()));
		composerRef.current?.refocus();
	};

	const restoreQueueContentToDraft = (content: SessionQueueContent): void => {
		const messages = [...content.steering, ...content.followUp];
		restoreTextToDraft(messages.map((message) => message.text).join("\n\n"));
		const images = messages.flatMap((message) => message.images ?? []);
		composerRef.current?.restoreAttachments(
			images.map((image, index) => ({
				name: `queued-image-${index + 1}`,
				content: image,
			})),
		);
	};

	const drainQueueToDraft = async (): Promise<void> => {
		const content = await getTransport().request("session.clearQueue", {
			sessionId,
			requireTextOnly: true,
		});
		restoreQueueContentToDraft(content);
	};

	const openContext = () => useAppStore.getState().requestToolView(workspaceId, "context");

	const performCompact = (instructions?: string) =>
		compactChat(sessionId, { instructions, prepare: drainQueueToDraft });

	const performRename = (title: string) => {
		void getTransport()
			.request("session.rename", { workspaceId, sessionId, title })
			.catch((err) => useAppStore.getState().appendErrorTurn(sessionId, errorText(err)));
	};

	const performSend = (
		text: string,
		attachments: ChatAttachment[],
		behavior: Exclude<SubmitBehavior, "interrupt">,
	) => {
		const queued = behavior !== "send";
		if (!queued && (text || attachments.length > 0)) {
			transcriptRef.current?.armImmediateTurn();
			useAppStore.getState().appendUserMessage(sessionId, text, attachments);
		}
		const images = attachments.map((a) => a.content);
		const params = { sessionId, text, ...(images.length > 0 ? { images } : {}) };
		const method =
			behavior === "steer"
				? "session.steer"
				: behavior === "followUp"
					? "session.followUp"
					: "session.prompt";
		getTransport()
			.request(method, params)
			.catch((err) => {
				const code = wsErrorCode(err);
				const removing = code === "WORKSPACE_REMOVING";
				useAppStore
					.getState()
					.appendErrorTurn(
						sessionId,
						removing ? translate("chat.view.workspaceRemoving") : errorText(err),
					);
				const unsent = removing || code === "FRAME_TOO_LARGE";
				if (queued || unsent) restoreTextToDraft(text);
				if (unsent) composerRef.current?.restoreAttachments(attachments);
				if (!queued) {
					const streaming = useAppStore.getState().sessions[sessionId]?.isStreaming ?? false;
					transcriptRef.current?.cancelImmediateTurn(streaming);
				}
			});
	};

	const abortThenSend = (text: string, attachments: ChatAttachment[]) => {
		getTransport()
			.request("session.abort", { sessionId })
			.then(() => performSend(text, attachments, "send"))
			.catch((err) => {
				useAppStore.getState().appendErrorTurn(sessionId, errorText(err));
				restoreTextToDraft(text);
			});
	};

	const sendWithFiles = (
		text: string,
		attachments: ChatAttachment[],
		behavior: SubmitBehavior,
		files: PromptFile[],
		upload: ComposerUpload,
	): Promise<ComposerSubmitDisposition> =>
		uploadPromptFiles(workspaceId, files, upload).then(
			(paths): ComposerSubmitDisposition => {
				const full = withAttachedFiles(text, paths);
				if (behavior === "interrupt") abortThenSend(full, attachments);
				else performSend(full, attachments, behavior);
				return { accepted: true };
			},
			(error: unknown): ComposerSubmitDisposition => ({
				accepted: false,
				reason: attachmentFailureText(error),
			}),
		);

	const onSubmit = (
		text: string,
		attachments: ChatAttachment[],
		behavior: SubmitBehavior,
		files: PromptFile[],
		upload: ComposerUpload,
	): ComposerSubmitDisposition | Promise<ComposerSubmitDisposition> => {
		const nativeCommand = parseNativeChatCommand(text, canRenameChat, supportsRewind);
		if (nativeCommand?.kind === "rewind") {
			if (attachments.length > 0 || files.length > 0)
				return { accepted: false, reason: t("chat.rewind.attachmentError") };
			if (!canRewind) return { accepted: false, reason: t("chat.rewind.busy") };
			setRewindTarget(null);
			return { accepted: true };
		}
		if (nativeCommand?.kind === "compact") {
			const submissionError = compactSubmissionError(
				attachments.length > 0,
				queue.hasImages === true,
				files.length > 0,
			);
			if (submissionError) return { accepted: false, reason: submissionError };
			performCompact(nativeCommand.instructions);
			return { accepted: true };
		}
		if (nativeCommand?.kind === "name") {
			const prepared = prepareNameChatCommand(
				nativeCommand.title,
				attachments.length > 0,
				files.length > 0,
			);
			if ("reason" in prepared) return { accepted: false, reason: prepared.reason };
			performRename(prepared.title);
			return { accepted: true };
		}
		const noteSent = () => setLastSent((previous) => ({ text, seq: (previous?.seq ?? 0) + 1 }));
		if (files.length > 0)
			return sendWithFiles(text, attachments, behavior, files, upload).then((disposition) => {
				if (disposition.accepted) noteSent();
				return disposition;
			});
		noteSent();
		if (behavior !== "interrupt") {
			performSend(text, attachments, behavior);
			return { accepted: true };
		}
		abortThenSend(text, attachments);
		return { accepted: true };
	};

	const removeQueued = (kind: QueueLane, index: number) =>
		getTransport().request("session.removeQueued", { sessionId, kind, index });

	const onEditQueued = (kind: QueueLane, index: number) =>
		void removeQueued(kind, index)
			.then(({ removed }) => {
				if (removed === null) return;
				restoreQueueContentToDraft({ steering: [removed], followUp: [] });
			})
			.catch(() => {});

	const onRemoveQueued = (kind: QueueLane, index: number) =>
		void removeQueued(kind, index).catch(() => {});

	const onAbort = () => {
		composerRef.current?.refocus();
		void getTransport()
			.request("session.abort", { sessionId, restoreQueue: true })
			.then(({ restoredQueue }) => {
				if (restoredQueue) restoreQueueContentToDraft(restoredQueue);
			})
			.catch(() => {});
	};

	const onDismissHistory = () => {
		closeHistory();
		composerRef.current?.refocus();
	};

	const onHistoryOutsidePress = () => {
		closeHistory();
		setTimeout(() => {
			if (document.activeElement === document.body) composerRef.current?.refocus();
		});
	};

	const onHistoryOpen = () => (historyState.open ? onDismissHistory() : openOverlay(draft));

	const onManageTemplates = () => useAppStore.getState().openSettings(SettingsSection.Templates);

	const onInsertHit = (hit: PromptHit) => {
		composerRef.current?.insertText(hit.text);
		closeHistory();
	};

	const onInsertAndSendHit = (hit: PromptHit) => {
		composerRef.current?.insertAndSubmit(hit.text, isStreaming ? "followUp" : "send");
		closeHistory();
	};

	const onSaveAsTemplateHit = (hit: PromptHit) => {
		closeHistory();
		setSaveAsTemplateHit(hit);
	};

	const onDeleteHistoryChat = async (targetWorkspaceId: string, targetSessionId: string) => {
		try {
			await getTransport().request("session.delete", {
				workspaceId: targetWorkspaceId,
				sessionId: targetSessionId,
			});
			closeHistory();
			useAppStore.getState().deleteChat(targetWorkspaceId, targetSessionId);
		} catch (err) {
			toast.error(errorText(err), translate("chat.view.deleteFailed"));
		}
	};

	const loadTemplate = useCallback(
		(name: string) => getTransport().request("template.get", { workspaceId, name }),
		[workspaceId],
	);
	const applyTemplate = useCallback(
		(template: ParsedTemplate) => composerRef.current?.insertTemplate(template),
		[],
	);
	const { pending: templatePending, pick: onPickTemplate } = useTemplateCommandPicker({
		draft,
		contextKey: `${workspaceId}:${sessionId}`,
		load: loadTemplate,
		onApply: applyTemplate,
	});

	const historyOpenRequest = useAppStore((s) => s.historyOpenRequest);
	const historyOverlayOpen = historyState.open;
	useEffect(() => {
		if (historyOpenRequest?.sessionId !== sessionId) return;
		if (useAppStore.getState().historyOpenRequest !== historyOpenRequest) return;
		useAppStore.getState().clearHistoryOpen();
		if (historyOverlayOpen) cycleScope();
		else composerRef.current?.openHistory();
	}, [historyOpenRequest, sessionId, historyOverlayOpen, cycleScope]);

	const composerHeld = imageDraft.upload !== null;
	useLayoutEffect(() => {
		const composer = composerRef.current;
		if (!composerEdit || !composer || composerHeld) return;
		composer.applyEdit(composerEdit.kind, composerEdit.text);
		useAppStore.getState().consumeComposerEdit(sessionId, composerEdit.id);
	}, [composerEdit, sessionId, composerHeld]);

	const mayClaimFocus = useCallback(
		(toolCallId: string) =>
			selectQuestionMayClaimFocus(useAppStore.getState(), sessionId, toolCallId),
		[sessionId],
	);
	const composerFocusRequested = useAppStore((s) =>
		selectComposerFocusRequested(s, workspaceId, sessionId),
	);
	useEffect(() => {
		if (!composerFocusRequested) return;
		const store = useAppStore.getState();
		const dismissHistory = store.composerFocusRequest?.dismissHistory === true;
		const waiting = awaitingToolCallIdOf(store.sessions[sessionId]?.hostState ?? null) ?? null;
		store.serveComposerFocusRequest(sessionId, waiting);
		if (dismissHistory) {
			if (store.historyOpenRequest?.sessionId === sessionId) store.clearHistoryOpen();
			if (historyOverlayOpen) closeHistory();
		}
		composerRef.current?.refocus();
	}, [composerFocusRequested, sessionId, historyOverlayOpen, closeHistory]);

	const widgetEntries = Object.entries(extUiWidget);
	const disableNotice = () => {
		setDisablingNotice(true);
		getTransport()
			.request("provider.disableWarning", { warning: "anthropicExtraUsage" })
			.then(() => useAppStore.getState().silenceNotice("anthropicExtraUsage"))
			.catch((err) => toast.error(errorText(err), translate("chat.extraUsage.disableFailed")))
			.finally(() => setDisablingNotice(false));
	};
	const focusComposer = useCallback(() => composerRef.current?.refocus(), []);
	const waitingQuestion = useCallback(
		() => dockTarget?.querySelector<HTMLElement>(FOCUS_CLAIM) ?? null,
		[dockTarget],
	);
	const focusWaitingQuestion = () => {
		const claim = waitingQuestion();
		if (!claim) return false;
		focusAndReveal(claim);
		return document.activeElement === claim;
	};
	// Keep a stable `onTryAgain` identity (it is passed to every transcript row) while always calling the
	// latest `performSend` closure.
	const performSendRef = useRef(performSend);
	useInsertionEffect(() => {
		performSendRef.current = performSend;
	});
	const onTryAgain = useCallback(() => performSendRef.current(TRY_AGAIN_PROMPT, [], "send"), []);
	const disableServerFallback = useCallback(async () => {
		try {
			await getTransport().request("session.disableServerFallback", { sessionId });
		} catch (err) {
			if (wsErrorCode(err) !== "SERVER_FALLBACK_NOT_USED") throw err;
		}
		performSendRef.current(TRY_AGAIN_PROMPT, [], "send");
	}, [sessionId]);
	const sendSuggestion = useCallback(
		(text: string) => performSendRef.current(text, [], "send"),
		[],
	);
	const editSuggestion = useCallback(
		(text: string) => composerRef.current?.insertAtCaret(text),
		[],
	);

	return (
		<div
			ref={chatViewRef}
			data-testid="chat-view"
			data-line-width-bounded={chatLineWidthBounded}
			data-message-order={chatMessageOrder}
			className="flex h-full min-h-0 min-w-0 flex-col bg-container-workspace-bg [container-type:size]"
		>
			<div className="shrink-0">
				<ChatHeader
					resources={
						resources.visible ? (
							<span className="flex shrink-0 items-center gap-2">
								<ResourcesButton
									ref={resourcesTrigger}
									activeCount={
										resources.authoritative
											? resources.groups.activeCount + resources.groups.mcpActiveCount
											: null
									}
									working={resources.authoritative && resources.groups.activeCount > 0}
									open={inspectorOpen}
									onClick={() => setInspectorOpen(!inspectorOpen)}
								/>
								{resources.groups.mcpAttentionCount > 0 ? (
									<ResourcesAttention
										count={resources.groups.mcpAttentionCount}
										onOpen={openMcpSettings}
									/>
								) : null}
							</span>
						) : null
					}
					stats={stats}
					statusEntries={Object.entries(extUiStatus)}
					links={headerLinks}
					onOpenContext={openContext}
					skillsStale={skillsStale}
					{...(projectId ? { onOpenSkills: () => setSkillsOpen(true) } : {})}
				/>
			</div>
			<ChatMediaContext.Provider
				value={{ resolveUrl: hostUrl, retryEpoch: syncedConnectionGeneration }}
			>
				<ChatTranscript
					ref={transcriptRef}
					sessionId={sessionId}
					workspaceId={workspaceId}
					onOpenFile={onOpenFile}
					workspaceRoot={workspaceRoot}
					focusComposer={focusComposer}
					waitingQuestion={waitingQuestion}
					mayClaimFocus={mayClaimFocus}
					landingChord={landingChord}
					openSubagentTranscript={setTranscriptChildId}
					resultOpener={resultOpener}
					onTryAgain={onTryAgain}
					onRewindFrom={canRewind ? setRewindTarget : undefined}
					historyOpen={historyState.open}
					inspectorOpen={inspectorOpen}
					stillRunning={stillRunning}
					readMcpOutput={supportsMcp ? readMcpOutput : undefined}
					openMcpSettings={supportsMcp ? openMcpSettings : undefined}
					openProviderSettings={openProviderSettings}
					disableServerFallback={supportsFallbackRepair ? disableServerFallback : undefined}
					findModel={findModel}
					dockTarget={dockTarget}
					onDockedInteractionChange={setDockedToolCallId}
					resourcesOverlay={
						resources.visible ? (
							<ResourcesInspector
								open={inspectorOpen}
								onOpenChange={setInspectorOpen}
								onEscapeKeyDown={(event) => {
									if (composerRef.current?.ownsEscape()) event.preventDefault();
								}}
								onCloseAutoFocus={returnToResources}
								{...resources.groups}
								now={now}
								authoritative={resources.authoritative}
								loading={resources.loading}
								staleness={resources.staleness}
								error={resources.projection?.error ?? null}
								actions={resources.actions}
								expanded={inspectorExpanded}
								onExpandedChange={setFinishedExpanded}
								{...(resources.loadOlder ? { onLoadMore: resources.loadOlder } : {})}
								retained={resources.retained}
								selectedId={inspectorSelectedId}
								onSelect={selectResource}
								onRetry={resources.retry}
								onStopCommand={resources.stopCommand}
								onStopSubagent={resources.stopSubagent}
								onStopAll={() => setStopAllOpen(true)}
								onMcpSetEnabled={resources.setMcpEnabled}
								onMcpReconnect={resources.reconnectMcp}
								onOpenMcpSettings={openMcpSettings}
								renderSubagentModel={renderSubagentModel}
								detail={
									selectedCommandId ? (
										<CommandLogView
											{...commandLog}
											onRetry={commandLog.retry}
											interrupted={
												resources.groups.finishedCommands.find(
													(command) => command.id === selectedCommandId,
												)?.interrupted === true
											}
											retained={resources.retained}
										/>
									) : selectedSubagentId ? (
										<SubagentTranscriptPane
											key={selectedSubagentId}
											workspaceId={workspaceId}
											parentSessionId={sessionId}
											childSessionId={selectedSubagentId}
										/>
									) : selectedMcpServer ? (
										<McpServerDetail
											workspaceId={workspaceId}
											sessionId={sessionId}
											server={selectedMcpServer}
											servers={resources.groups.mcpServers?.map((server) => server.name) ?? []}
										/>
									) : null
								}
							/>
						) : null
					}
				/>
			</ChatMediaContext.Provider>
			<div
				ref={setDockTarget}
				data-testid="chat-dock"
				className="flex max-h-[calc(var(--question-panel-height)*1cqh)] min-h-0 flex-col"
			/>
			{widgetEntries.length > 0 ? (
				<div className="shrink-0 border-border-default border-t bg-container-elevated-bg px-12 py-4 text-text-muted tr-text-metadata">
					{widgetEntries.map(([key, lines]) => (
						<div key={key}>{lines.join(" ")}</div>
					))}
				</div>
			) : null}
			<QueueStrip queue={queue} onEdit={onEditQueued} onRemove={onRemoveQueued} />
			{resources.visible && !inspectorOpen ? (
				<ResourcesDock
					commands={resources.groups.commands}
					subagents={resources.groups.subagents}
					finishedCount={resources.groups.finishedCount}
					collapsed={dockCollapsed(dockFold, dockedToolCallId)}
					onCollapsedChange={setDockCollapsed}
					now={now}
					authoritative={resources.authoritative}
					staleness={resources.staleness}
					actions={resources.actions}
					onInspect={openInspector}
					onOpenFinished={openFinished}
					onStopCommand={resources.stopCommand}
					onStopSubagent={resources.stopSubagent}
				/>
			) : null}
			{notice === "anthropicExtraUsage" ? (
				<ExtraUsageNotice
					context="chat"
					className="mx-12 mb-8 shrink-0"
					onDismiss={() => useAppStore.getState().dismissSessionNotice(sessionId)}
					onDisable={disableNotice}
					disabling={disablingNotice}
				/>
			) : null}
			<RepeatHintSlot
				draft={draft}
				location={repeatLocation}
				lastSent={lastSent}
				className="mx-12 mb-8 shrink-0"
				onUseCommand={(command) => {
					useAppStore.getState().setChatDraft(sessionId, command);
					composerRef.current?.refocus();
				}}
				onCommandsChanged={refreshCommands}
			/>
			<SuggestionChips
				sessionId={sessionId}
				suggestions={suggestions}
				onSend={sendSuggestion}
				onEdit={editSuggestion}
				shortcuts={suggestionShortcuts}
				chatRoot={chatRoot}
			/>
			<div className="relative shrink-0">
				<HistoryOverlay
					state={historyState}
					workspaceNames={workspaceNames}
					onQueryChange={setQuery}
					onSetScope={setScope}
					onToggleStage={toggleStage}
					onMoveSelection={moveSelection}
					onClose={onDismissHistory}
					onOutsidePress={onHistoryOutsidePress}
					onInsert={onInsertHit}
					onInsertAndSend={onInsertAndSendHit}
					onOpenMessage={openMessage}
					onSaveAsTemplate={onSaveAsTemplateHit}
					onDeleteChat={(wsId, id) => void onDeleteHistoryChat(wsId, id)}
					canDeleteChat={(wsId) =>
						selectWorkspaceById(useAppStore.getState(), wsId)?.kind !== "chat"
					}
				/>
				<Composer
					ref={composerRef}
					value={draft}
					onChange={(v) => useAppStore.getState().setChatDraft(sessionId, v)}
					readDraft={readDraft}
					imageOwner={imageOwner}
					acceptsFiles={acceptsFiles}
					onAttachmentNotice={toast.info}
					isStreaming={isStreaming}
					awaitingResponse={awaitingResponse}
					growthLimit={composerGrowthLimit}
					commands={mergedCommands}
					templatePending={templatePending}
					mentionCandidates={mentionCandidates}
					recentPrompts={recentPrompts}
					models={models}
					modelsRefreshing={modelsRefreshing}
					onRefreshModels={onRefreshModels}
					currentModel={currentModel}
					thinkingLevel={thinkingLevel}
					modelPreferences={modelPreferences}
					onMentionQuery={onMentionQuery}
					onSlashActive={setSlashActive}
					onSelectModel={onSelectModel}
					onSelectThinking={onSelectThinking}
					onSubmit={onSubmit}
					onAbort={onAbort}
					onEnterTranscript={() => transcriptRef.current?.focusNewest()}
					onShiftTabOut={focusWaitingQuestion}
					onScrollTranscript={(direction) => transcriptRef.current?.scrollPage(direction)}
					onHistoryOpen={onHistoryOpen}
					onPickTemplate={onPickTemplate}
					onManageTemplates={onManageTemplates}
					templatesEmpty={templatesEmpty}
					pullRequests={pullRequests}
					pullRequestNotice={t("chat.prCompletion.busyWorkspace")}
				/>
			</div>
			{rewindTarget !== undefined ? (
				<RewindDialog
					target={rewindTarget}
					load={loadRewindPoints}
					prepareRewind={prepareRewind}
					canRewind={canRewind}
					onClose={() => setRewindTarget(undefined)}
				/>
			) : null}
			<TemplateEditorDialog
				open={saveAsTemplateHit != null}
				onOpenChange={(open) => {
					if (!open) setSaveAsTemplateHit(null);
				}}
				workspaceId={workspaceId}
				initialBody={saveAsTemplateHit?.text ?? ""}
			/>
			<Dialog open={stopAllOpen} onOpenChange={setStopAllOpen}>
				<DialogContent onCloseAutoFocus={returnToResources}>
					<DialogTitle>{t("chat.view.stopAllTitle")}</DialogTitle>
					<DialogDescription>
						{t("chat.view.stopAllDescription", { count: resources.groups.subagents.length })}
					</DialogDescription>
					<DialogFooter>
						<Button variant="ghost" onClick={() => setStopAllOpen(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							data-testid="resources-stop-all-confirm"
							disabled={
								!resources.authoritative ||
								resources.groups.subagents.length === 0 ||
								resources.actions.all?.pending
							}
							onClick={() => {
								resources.stopAll();
								setStopAllOpen(false);
							}}
						>
							{t("chat.view.stopAllConfirm", { count: resources.groups.subagents.length })}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{transcriptChildId ? (
				<SubagentTranscriptDialog
					key={`${workspaceId}:${sessionId}:${transcriptChildId}`}
					workspaceId={workspaceId}
					parentSessionId={sessionId}
					childSessionId={transcriptChildId}
					onOpenChange={(open) => {
						if (!open) setTranscriptChildId(null);
					}}
				/>
			) : null}
			{projectId ? (
				<SkillsDialog
					projectId={projectId}
					workspace={{
						workspaceId,
						sessionId,
						streaming: isStreaming,
						stale: skillsStale,
						onReloaded: (syncedTick) =>
							useAppStore.getState().markSkillsSynced(sessionId, syncedTick),
					}}
					open={skillsOpen}
					onOpenChange={setSkillsOpen}
				/>
			) : null}
		</div>
	);
}
