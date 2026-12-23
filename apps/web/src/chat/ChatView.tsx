import {
	type PromptHit,
	type QueueLane,
	REQUEST_IMAGE_BASE64_BUDGET,
	type SessionQueueContent,
	sameModel,
	type TemplateInfo,
	type ThinkingLevel,
	withAttachedFiles,
} from "@thinkrail/contracts";
import { t as translate, useT } from "@thinkrail/locales/react";
import { focusAndReveal } from "@thinkrail/ui/focus";
import { cn } from "@thinkrail/ui/utils";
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
import { type ChatAction, randomUuid, withRestoredDraft } from "@/lib";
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
	selectPromptMayQueue,
	selectQuestionMayClaimFocus,
	selectScheduledSendSupported,
	selectScheduledSends,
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
	wsErrorCode,
} from "@/transport";
import type { ResultTarget } from "./ChatActions";
import { ChatHeader } from "./ChatHeader";
import { ChatMediaContext } from "./ChatImage";
import {
	type ChatResourcesCardData,
	DockedResourcesCard,
	FloatingResourcesCard,
	useResourcesCard,
} from "./ChatResourcesCard";
import ChatTranscript, { type ChatTranscriptHandle } from "./ChatTranscript";
import {
	Composer,
	type ComposerHandle,
	type ComposerSubmitDisposition,
	type ComposerUpload,
	type MentionCandidate,
	type SubmitBehavior,
} from "./Composer";
import { chatHeaderItems } from "./chatHeaderItems";
import { compactChat } from "./compaction";
import { deriveComposerSuggestions } from "./composerSuggestions";
import { ExtraUsageNotice } from "./ExtraUsageNotice";
import { mentionLookup, type OpenChatFile } from "./fileTargets";
import { HistoryOverlay } from "./HistoryOverlay";
import { IslandBubbles } from "./IslandBubbles";
import { awaitingToolCallIdOf } from "./interactionState";
import { ActivityPreview } from "./LiveActivity";
import { parseModelRef } from "./ModelEffortLabel";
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
import { RepeatHintSlot } from "./RepeatHintSlot";
import { deriveRecentPrompts } from "./recentPrompts";
import { openResourceTab } from "./resourceTabs";
import { SkillsDialog } from "./SkillsDialog";
import { SuggestionChips, type SuggestionShortcut } from "./SuggestionChips";
import { TemplateEditorDialog } from "./TemplateEditorDialog";
import { useToolRegistry } from "./toolRegistry";
import { useChatResources } from "./useChatResources";
import { useLiveActivity, useRoundOutcome } from "./useLiveActivity";
import { useModelCatalog } from "./useModelCatalog";
import { useModelPreferences } from "./useModelPreferences";
import type { SentPrompt } from "./useRepeatHint";
import { useSessionStats } from "./useSessionStats";
import "./tools/register";
import type { ChatAttachment } from "./types";
import { useHistorySearch } from "./useHistorySearch";

const TRY_AGAIN_PROMPT = "Try again.";

const FOCUS_CLAIM = "[data-focus-claim]";

const NO_CHAT_ACTIONS: readonly ChatAction[] = [];
const NO_KEYS: readonly string[] = [];

function finishedAt({
	finishedCommands,
	finishedSubagents,
}: {
	finishedCommands: readonly { finishedAt?: number }[];
	finishedSubagents: readonly { finishedAt?: number }[];
}): number[] {
	return [...finishedCommands, ...finishedSubagents].flatMap((resource) =>
		resource.finishedAt === undefined ? [] : [resource.finishedAt],
	);
}

export default function ChatView({
	sessionId,
	workspaceId,
	onOpenFile,
	landingChord,
	suggestionShortcuts,
	composerKeys = NO_KEYS,
	chatActions = NO_CHAT_ACTIONS,
}: {
	sessionId: string;
	workspaceId: string;
	onOpenFile?: OpenChatFile | undefined;
	landingChord: string;
	suggestionShortcuts: readonly SuggestionShortcut[];
	composerKeys?: readonly string[];
	chatActions?: readonly ChatAction[];
}) {
	const t = useT();
	const sessionExists = useAppStore((s) => s.sessions[sessionId] !== undefined);
	const isStreaming = useAppStore((s) => s.sessions[sessionId]?.isStreaming ?? false);
	const awaitingResponse = useAppStore(
		(s) => awaitingToolCallIdOf(s.sessions[sessionId]?.hostState ?? null) != null,
	);
	const draft = useAppStore((s) => s.sessions[sessionId]?.draft ?? "");
	const composerCollapse = useAppStore((s) => s.composerCollapse);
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
	const canSchedule = useAppStore(selectScheduledSendSupported);
	const scheduled = useAppStore((s) => selectScheduledSends(s, sessionId));
	const canRenameChat = useAppStore(selectCanRenameChat);
	const supportsMcp = useAppStore(selectSupportsMcp);
	const supportsFallbackRepair = useAppStore(selectSupportsServerFallbackRepair);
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
	const liveActivity = useLiveActivity(sessionId);
	const roundOutcome = useRoundOutcome(workspaceId, sessionId, workspaceRoot);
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
	const openSubagentTranscript = useCallback(
		(childSessionId: string, roleName?: string) =>
			openResourceTab(
				workspaceId,
				{ sessionId, resource: "subagent", resourceId: childSessionId, name: roleName },
				"preview",
			),
		[workspaceId, sessionId],
	);
	const composerRef = useRef<ComposerHandle>(null);
	const transcriptRef = useRef<ChatTranscriptHandle>(null);
	const resources = useChatResources(workspaceId, sessionId);
	const resourcesCard = useResourcesCard({
		workspaceId,
		sessionId,
		available: resources.visible,
		attention: resources.groups.activeCount > 0 || resources.groups.mcpAttentionCount > 0,
	});
	const openResources = useCallback(
		() => useAppStore.getState().requestToolView(workspaceId, "resources"),
		[workspaceId],
	);
	const now = useNow();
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
		const commandNames = new Map(
			resources.visible
				? [...commands, ...finishedCommands].map((command) => [command.id, command.name])
				: [],
		);
		const subagentRoles = new Map(
			resources.visible
				? [...subagents, ...finishedSubagents].map((child) => [
						child.childSessionId,
						child.roleName,
					])
				: [],
		);
		return (target: ResultTarget): (() => void) | undefined => {
			if (target.kind === "command") {
				const name = commandNames.get(target.id);
				return name === undefined
					? undefined
					: () =>
							openResourceTab(
								workspaceId,
								{ sessionId, resource: "command", resourceId: target.id, name },
								"preview",
							);
			}
			const { childSessionId } = target;
			return () => openSubagentTranscript(childSessionId, subagentRoles.get(childSessionId));
		};
	}, [resources.visible, resources.groups, workspaceId, sessionId, openSubagentTranscript]);

	const stillRunning =
		resources.visible && resources.authoritative && resources.groups.activeCount > 0
			? {
					count: resources.groups.activeCount,
					onOpen: (opener: HTMLElement) =>
						resourcesCard.open(
							resources.groups.subagents.length > 0 ? "subagent" : "command",
							opener,
						),
				}
			: undefined;
	const resourcesCardData: ChatResourcesCardData = {
		commands: resources.groups.commands,
		subagents: resources.groups.subagents,
		mcpServers: resources.groups.mcpServers,
		now,
		authoritative: resources.authoritative,
		staleness: resources.staleness,
		actions: resources.actions,
		onOpenMcpSettings: openMcpSettings,
		onStopCommand: resources.stopCommand,
		onStopSubagent: resources.stopSubagent,
	};

	const resourcesActive = resources.authoritative
		? resources.groups.activeCount + resources.groups.mcpActiveCount
		: null;
	const headerMenuData = resources.visible
		? { "data-resources-active": resourcesActive === null ? "unknown" : String(resourcesActive) }
		: undefined;
	const headerItems = chatHeaderItems(t, {
		resources: resources.visible
			? {
					activeCount: resourcesActive,
					working: resources.authoritative && resources.groups.activeCount > 0,
					mcpAttention: resources.groups.mcpAttentionCount,
					onOpen: openResources,
					onOpenMcpSettings: openMcpSettings,
				}
			: null,
		skills: projectId ? { stale: skillsStale, onOpen: () => setSkillsOpen(true) } : null,
	});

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
	const connected = status === "connected";
	useEffect(() => {
		if (!canSchedule || !connected) return;
		let current = true;
		getTransport()
			.request("session.listScheduled", { sessionId })
			.then((list) => {
				if (current) useAppStore.getState().applyScheduledSends(sessionId, list);
			})
			.catch(() => {});
		return () => {
			current = false;
		};
	}, [sessionId, canSchedule, connected]);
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
			),
		[canRenameChat, commands, t, templates],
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
		composerRef.current?.refocusRestored(readDraft());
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

	const performSend = (text: string, attachments: ChatAttachment[], behavior: SubmitBehavior) => {
		const queued = behavior !== "send" || selectPromptMayQueue(useAppStore.getState(), sessionId);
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
				if (unsent || (queued && method === "session.prompt"))
					composerRef.current?.restoreAttachments(attachments);
				if (!queued) {
					const streaming = useAppStore.getState().sessions[sessionId]?.isStreaming ?? false;
					transcriptRef.current?.cancelImmediateTurn(streaming);
				}
			});
	};

	const abortThenSend = (text: string, attachments: ChatAttachment[]) => {
		getTransport()
			.request("session.abort", { sessionId })
			.then(() => performSend(text, attachments, "interrupt"))
			.catch((err) => {
				useAppStore.getState().appendErrorTurn(sessionId, errorText(err));
				restoreTextToDraft(text);
				composerRef.current?.restoreAttachments(attachments);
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
		const nativeCommand = parseNativeChatCommand(text, canRenameChat);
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

	const scheduleFailureText = (error: unknown): string => {
		const code = wsErrorCode(error);
		if (code === "SCHEDULE_TRANSCRIPT") return translate("chat.composer.scheduleTranscript");
		if (code === "SCHEDULE_LIMIT") return translate("chat.composer.scheduleLimit");
		if (code === "SCHEDULE_INVALID") return translate("chat.composer.scheduleInvalid");
		if (code === "WORKSPACE_REMOVING") return translate("chat.view.workspaceRemoving");
		return translate("chat.composer.scheduleFailed");
	};

	const uncertainSchedule = useRef<{
		sessionId: string;
		operationId: string;
		text: string;
		images: string[];
	} | null>(null);
	const requestSchedule = async (
		text: string,
		attachments: ChatAttachment[],
		sendAt: number,
	): Promise<ComposerSubmitDisposition> => {
		const images = attachments.map((a) => a.content);
		const pending = uncertainSchedule.current;
		const operationId =
			pending?.sessionId === sessionId &&
			pending.text === text &&
			pending.images.length === images.length &&
			images.every((image, i) => image.data === pending.images[i])
				? pending.operationId
				: randomUuid();
		try {
			const send = await getTransport().request("session.schedule", {
				sessionId,
				operationId,
				text,
				sendAt,
				...(images.length ? { images } : {}),
			});
			uncertainSchedule.current = null;
			const current = useAppStore.getState().scheduledSends[sessionId] ?? [];
			if (!current.some((item) => item.id === send.id))
				useAppStore.getState().applyScheduledSends(
					sessionId,
					[...current, send].sort((a, b) => a.sendAt - b.sendAt),
				);
			return { accepted: true };
		} catch (error) {
			if (wsErrorCode(error) === "SCHEDULE_RETIRED") {
				uncertainSchedule.current = null;
				return { accepted: true };
			}
			if (wsErrorCode(error)) return { accepted: false, reason: scheduleFailureText(error) };
			const saved = useAppStore
				.getState()
				.scheduledSends[sessionId]?.some((item) => item.id === operationId);
			if (saved) {
				uncertainSchedule.current = null;
				return { accepted: true };
			}
			uncertainSchedule.current = {
				sessionId,
				operationId,
				text,
				images: images.map((i) => i.data),
			};
			return { accepted: false, reason: translate("chat.composer.scheduleUnconfirmed") };
		}
	};

	const onSchedule = (
		text: string,
		attachments: ChatAttachment[],
		files: PromptFile[],
		upload: ComposerUpload,
		sendAt: number,
	): Promise<ComposerSubmitDisposition> | ComposerSubmitDisposition => {
		if (parseNativeChatCommand(text, canRenameChat))
			return { accepted: false, reason: translate("chat.composer.scheduleCommand") };
		const dispatch = (body: string) => {
			upload.signal.throwIfAborted();
			upload.onScheduling();
			return requestSchedule(body, attachments, sendAt);
		};
		if (files.length === 0) return dispatch(text);
		return uploadPromptFiles(workspaceId, files, upload).then(
			(paths) => dispatch(withAttachedFiles(text, paths)),
			(error: unknown): ComposerSubmitDisposition => ({
				accepted: false,
				reason: attachmentFailureText(error),
			}),
		);
	};

	const unschedule = (id: string) =>
		getTransport().request("session.unschedule", { sessionId, id });

	const editBudget = () =>
		REQUEST_IMAGE_BASE64_BUDGET -
		imageOwner.read().images.reduce((sum, image) => sum + image.content.data.length, 0);
	const onEditScheduled = (id: string) =>
		void getTransport()
			.request("session.unschedule", { sessionId, id, editBudget: editBudget() })
			.then(async ({ removed }) => {
				if (
					!removed ||
					useAppStore.getState().sessions[sessionId]?.promptImages.generation !==
						imageDraft.generation
				)
					return;
				if (
					(removed.images ?? []).reduce((sum, image) => sum + image.data.length, 0) > editBudget()
				) {
					toast.error(translate("chat.promptImages.limitReached"));
					return;
				}
				useAppStore.getState().restoreScheduledDraft(sessionId, imageDraft.generation, removed);
				composerRef.current?.refocusRestored(readDraft());
				await unschedule(id);
			})
			.catch((error: unknown) =>
				toast.error(
					wsErrorCode(error) === "SCHEDULE_IMAGES"
						? translate("chat.promptImages.limitReached")
						: errorText(error),
				),
			);

	const onRemoveScheduled = (id: string) =>
		void unschedule(id).catch((error: unknown) => toast.error(errorText(error)));

	const onSendScheduledNow = (id: string) =>
		void getTransport()
			.request("session.sendScheduledNow", { sessionId, id })
			.catch((error: unknown) => toast.error(errorText(error)));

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

	const composerAtTop = chatMessageOrder === "newest-first";
	const historyOverlay = (
		<HistoryOverlay
			side={composerAtTop ? "below" : "above"}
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
			canDeleteChat={(wsId) => selectWorkspaceById(useAppStore.getState(), wsId)?.kind !== "chat"}
		/>
	);
	const composer = (
		<Composer
			placement={composerAtTop ? "header" : "bottom"}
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
			{...(canSchedule ? { onSchedule } : {})}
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
			collapsible={composerCollapse}
			holdOpen={historyState.open}
			focusKeys={composerKeys}
			activity={liveActivity?.status ?? null}
			activityPreview={
				liveActivity ? (
					<ActivityPreview
						model={
							liveActivity.model
								? (findModel(liveActivity.model)?.name ?? liveActivity.model)
								: (currentModel?.name ?? null)
						}
						level={liveActivity.model ? liveActivity.level : currentModel ? thinkingLevel : null}
						steps={liveActivity.steps}
						context={stats?.contextUsage ?? null}
					/>
				) : null
			}
			outcome={roundOutcome}
			background={(placement, opensDown) => (
				<IslandBubbles
					placement={placement}
					opensDown={opensDown}
					resources={
						resources.visible
							? {
									commands: resources.groups.commands.length,
									subagents: resources.groups.subagents.length,
									mcpAttention: resources.groups.mcpAttentionCount,
									finishedAt: finishedAt(resources.groups),
								}
							: null
					}
					openColumn={resourcesCard.highlight}
					onOpenCard={resourcesCard.open}
					onOpenFinished={openResources}
					queue={queue}
					onEditQueued={onEditQueued}
					onRemoveQueued={onRemoveQueued}
					scheduled={scheduled}
					onSendScheduledNow={onSendScheduledNow}
					onEditScheduled={onEditScheduled}
					onRemoveScheduled={onRemoveScheduled}
				/>
			)}
		/>
	);
	const chrome = [
		<div
			key="dock"
			ref={setDockTarget}
			data-testid="chat-dock"
			className="flex max-h-[calc(var(--question-panel-height)*1cqh)] min-h-0 flex-col"
		/>,
		widgetEntries.length > 0 ? (
			<div
				key="widgets"
				className={cn(
					"shrink-0 border-border-default bg-container-elevated-bg px-12 py-4 text-text-muted tr-text-metadata",
					composerAtTop ? "border-b" : "border-t",
				)}
			>
				{widgetEntries.map(([key, lines]) => (
					<div key={key}>{lines.join(" ")}</div>
				))}
			</div>
		) : null,
		notice === "anthropicExtraUsage" ? (
			<ExtraUsageNotice
				key="notice"
				context="chat"
				className={cn("mx-12 shrink-0", composerAtTop ? "mt-8" : "mb-8")}
				onDismiss={() => useAppStore.getState().dismissSessionNotice(sessionId)}
				onDisable={disableNotice}
				disabling={disablingNotice}
			/>
		) : null,
		<RepeatHintSlot
			key="repeat"
			draft={draft}
			location={repeatLocation}
			lastSent={lastSent}
			className={cn("mx-12 shrink-0", composerAtTop ? "mt-8" : "mb-8")}
			onUseCommand={(command) => {
				useAppStore.getState().setChatDraft(sessionId, command);
				composerRef.current?.refocus();
			}}
			onCommandsChanged={refreshCommands}
		/>,
		<SuggestionChips
			key="chips"
			sessionId={sessionId}
			suggestions={suggestions}
			onSend={sendSuggestion}
			onEdit={editSuggestion}
			shortcuts={suggestionShortcuts}
			chatRoot={chatRoot}
		/>,
	];
	const cardAtHeader = resourcesCard.edge === "header";
	const dockedResourcesCard = (
		<DockedResourcesCard
			workspaceId={workspaceId}
			sessionId={sessionId}
			card={resourcesCard}
			data={resourcesCardData}
		/>
	);
	const floatingResourcesCard = (
		<FloatingResourcesCard
			workspaceId={workspaceId}
			sessionId={sessionId}
			card={resourcesCard}
			data={resourcesCardData}
			boundary={chatRoot}
		/>
	);

	return (
		<div
			ref={chatViewRef}
			data-testid="chat-view"
			data-line-width-bounded={chatLineWidthBounded}
			data-message-order={chatMessageOrder}
			className="flex h-full min-h-0 min-w-0 flex-col bg-container-workspace-bg [container-type:size]"
		>
			<div className="relative shrink-0">
				{cardAtHeader ? floatingResourcesCard : null}
				<ChatHeader
					items={headerItems}
					menuData={headerMenuData}
					stats={stats}
					statusEntries={Object.entries(extUiStatus)}
					links={headerLinks}
					onOpenContext={openContext}
					island={
						composerAtTop ? (
							<>
								{composer}
								{historyOverlay}
							</>
						) : undefined
					}
				/>
			</div>
			{cardAtHeader ? dockedResourcesCard : null}
			{composerAtTop ? [...chrome].reverse() : null}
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
					openSubagentTranscript={openSubagentTranscript}
					resultOpener={resultOpener}
					onTryAgain={onTryAgain}
					historyOpen={historyState.open}
					latestEdgeCovered={resourcesCard.coversLatest}
					stillRunning={stillRunning}
					readMcpOutput={supportsMcp ? readMcpOutput : undefined}
					openMcpSettings={supportsMcp ? openMcpSettings : undefined}
					openProviderSettings={openProviderSettings}
					disableServerFallback={supportsFallbackRepair ? disableServerFallback : undefined}
					findModel={findModel}
					dockTarget={dockTarget}
				/>
			</ChatMediaContext.Provider>
			{composerAtTop ? null : chrome}
			{cardAtHeader ? null : dockedResourcesCard}
			<div className={cn("relative shrink-0", composerAtTop && !cardAtHeader && "pb-8")}>
				{cardAtHeader ? null : floatingResourcesCard}
				{composerAtTop ? null : historyOverlay}
				{composerAtTop ? null : composer}
			</div>
			<TemplateEditorDialog
				open={saveAsTemplateHit != null}
				onOpenChange={(open) => {
					if (!open) setSaveAsTemplateHit(null);
				}}
				workspaceId={workspaceId}
				initialBody={saveAsTemplateHit?.text ?? ""}
			/>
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
