import {
	RiBox3Line as Box,
	RiArrowDownSLine as ChevronDown,
	RiGitBranchLine as GitBranch,
	RiHome2Line as House,
	type RemixiconComponentType as LucideIcon,
	RiChat3Line,
	RiSparkling2Line as Sparkles,
	RiAlertLine as TriangleAlert,
} from "@remixicon/react";
import {
	type ModelDefault,
	PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION,
	REF_RESOURCE_PREVIEW_PROTOCOL_VERSION,
	type SlashCommandInfo,
	type TemplateInfo,
	type TemplateReadLocation,
	type ThinkingLevel,
	type WireModel,
	WORKSPACE_CREATION_PROTOCOL_VERSION,
	type Workspace,
	withAttachedFiles,
} from "@thinkrail/contracts";
import { i18n, T, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	COMMAND_PICKER,
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@thinkrail/ui/command";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { Textarea } from "@thinkrail/ui/textarea";
import { cn } from "@thinkrail/ui/utils";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { type DefaultPairOption, ModelEffortPicker } from "@/chat/ModelEffortPicker";
import { PullRequestCompletionMenu } from "@/chat/PullRequestCompletionMenu";
import {
	deriveProjectTrustNotice,
	type ProjectTrustNotice,
	trustEnablesText,
	trustGrantParams,
	untrustedNoticeText,
} from "@/chat/projectTrust";
import {
	AttachFilesButton,
	attachmentPasteDropHandlers,
	PromptImageChips,
	usePromptImages,
} from "@/chat/promptImages";
import { isPullRequestArgumentComplete, pullRequestReferenceOf } from "@/chat/pullRequestArguments";
import { usePullRequestCompletion } from "@/chat/pullRequestCompletion";
import { RepeatHintSlot } from "@/chat/RepeatHintSlot";
import { SkillsButton } from "@/chat/SkillsButton";
import { SkillsDialog } from "@/chat/SkillsDialog";
import { useModelCatalog } from "@/chat/useModelCatalog";
import { useModelPreferences } from "@/chat/useModelPreferences";
import { useProjectTrustSummary } from "@/chat/useProjectTrustSummary";
import {
	applyTemplateSlotEdit,
	beginTemplateSlotSession,
	finalizeTemplateSlotSession,
	type ParsedTemplate,
	promptTintClass,
	replaceSlashArgument,
	SlashCommandMenu,
	selectedSlashCommandValue,
	slashArgument,
	slashArgumentTint,
	slashCommandCatalogOrEmpty,
	slashCommandQuery,
	stepTemplateSlotSession,
	TemplateSlotHint,
	type TemplateSlotSessionState,
	templateToSlashCommand,
	useArgumentCompletion,
	usePendingSelection,
	useSlashCommandCompletion,
	useTemplateCommandPicker,
} from "@/prompt";
import {
	selectCatalogModel,
	selectChatsContainer,
	selectPickerModels,
	selectRepoProjects,
	toast,
	useAppStore,
	type WorkspaceRetryDraft,
} from "@/store";
import {
	attachmentFailureText,
	createSessionWithSkillBaseline,
	errorText,
	getTransport,
	supportsChatAttachments,
	uploadPromptFiles,
} from "@/transport";
import { BranchPicker } from "./BranchPicker";
import { useBranchList } from "./branches";
import { canStartProjectlessChat, startProjectlessChat } from "./chatActions";
import { ConfirmDialog } from "./ConfirmDialog";
import { enterDefaultWorkspace } from "./defaultWorkspace";

type WorkspaceTarget = "worktree" | "default" | "chat";

function skillListParams(projectId: string, baseRef: string | null) {
	return { projectId, ...(baseRef ? { baseRef } : {}) };
}

export function reconcileModel(
	models: readonly WireModel[],
	model: WireModel,
	catalogFresh: boolean,
): WireModel | "unavailable" | null {
	const found = selectCatalogModel(models, model);
	if (found) return found;
	return catalogFresh && models.length > 0 ? "unavailable" : null;
}

const PILL =
	"flex h-32 min-w-0 items-center gap-8 rounded-sm border border-control-border-default bg-clip-padding bg-control-bg px-8 tr-text-ui text-text-default transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[open=true]:border-control-border-active data-[open=true]:bg-control-bg-selected";

async function refreshProjectWorkspaces(projectId: string): Promise<void> {
	useAppStore.getState().expandProject(projectId);
	const rows = await getTransport().request("workspace.list", { projectId });
	useAppStore.getState().setWorkspaces(projectId, rows);
}

/** Closing the dialog discards the prompt; ask first only when the user typed something beyond the seeded text. */
export function shouldConfirmDiscard(prompt: string, seeded: string, creating: boolean): boolean {
	return !creating && prompt.trim() !== "" && prompt !== seeded;
}

export function NewWorkspaceDialog({
	open,
	projectId,
	initialPrompt,
	promptNote,
	retryDraft,
	onOpenChange,
}: {
	open: boolean;
	/** The repository new work starts in; `null` when none is open — the chat target is the only one left. */
	projectId: string | null;
	initialPrompt?: string;
	promptNote?: string;
	retryDraft?: WorkspaceRetryDraft;
	onOpenChange: (open: boolean) => void;
}) {
	const t = useT();
	const projects = useAppStore((s) => s.projects);
	const repoProjects = useAppStore(useShallow(selectRepoProjects));
	const chatsContainer = useAppStore(selectChatsContainer);
	const canChat = useAppStore(canStartProjectlessChat);
	const protocolVersion = useAppStore((s) => s.protocolVersion);

	const initialTarget: WorkspaceTarget = projectId === null ? "chat" : "worktree";
	const [selectedProjectId, setSelectedProjectId] = useState(
		projectId ?? repoProjects[0]?.id ?? chatsContainer?.id ?? "",
	);
	const [target, setTarget] = useState<WorkspaceTarget>(initialTarget);
	const chat = target === "chat";
	const scopeProjectId = chat && chatsContainer ? chatsContainer.id : selectedProjectId;
	const [baseRef, setBaseRef] = useState<string>("");
	const [prompt, setPrompt] = useState("");
	const [skillCommands, setSkillCommands] = useState<SlashCommandInfo[]>([]);
	const [templates, setTemplates] = useState<TemplateInfo[]>([]);
	const [slotSession, setSlotSession] = useState<TemplateSlotSessionState | null>(null);
	const [model, setModel] = useState<WireModel | null>(null);
	const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>("medium");
	const [hostDefault, setHostDefault] = useState<ModelDefault | null>(null);
	const [explicitPair, setExplicitPair] = useState(false);
	const pendingDefault = useRef<(() => void) | null>(null);
	const pickExplicitly = useCallback(() => {
		pendingDefault.current?.();
		pendingDefault.current = null;
		setExplicitPair(true);
	}, []);
	const attachedImages = usePromptImages(undefined, supportsChatAttachments(protocolVersion));
	const [creating, setCreating] = useState(false);
	const [trusting, setTrusting] = useState(false);
	const [manageSkills, setManageSkills] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const promptRef = useRef<HTMLTextAreaElement>(null);
	const hostDefaultAsked = useRef(false);
	const targetGroupName = useId();
	const [dialogEl, setDialogEl] = useState<HTMLElement | null>(null);
	const updatePromptDraft = useCallback(
		(nextPrompt: string, nextSlotSession: TemplateSlotSessionState | null) => {
			setPrompt(nextPrompt);
			setSlotSession(nextSlotSession);
		},
		[],
	);

	const focusPromptSelection = usePendingSelection(promptRef);

	const [catalogRefresh, setCatalogRefresh] = useState(0);
	const baseChosenFor = useRef<string | null>(null);
	const prefetchBase = (ref: string) => {
		if (!ref) return;
		getTransport()
			.request("git.prefetch", { projectId: selectedProjectId, ref })
			.then(({ ok }) => {
				if (ok) setCatalogRefresh((n) => n + 1);
			})
			.catch(() => {});
	};

	const {
		branches,
		failed: branchesFailed,
		refreshing,
		refresh: refreshBranches,
	} = useBranchList(open && !chat ? selectedProjectId : null, (list) => {
		if (baseChosenFor.current === selectedProjectId) return;
		const initial = retryDraft?.baseRef ?? list.defaultBranch;
		setBaseRef(initial);
		prefetchBase(initial);
	});

	const selectBaseRef = (ref: string) => {
		baseChosenFor.current = selectedProjectId;
		setBaseRef(ref);
		if (branches?.remote.includes(ref)) prefetchBase(ref);
	};
	const supportsProjectTemplatePreview =
		protocolVersion !== null && protocolVersion >= PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION;
	const refPreview =
		target === "worktree" &&
		protocolVersion !== null &&
		protocolVersion >= REF_RESOURCE_PREVIEW_PROTOCOL_VERSION;
	const previewRef = refPreview && baseRef ? baseRef : null;
	const previewPending = refPreview && !baseRef && !branchesFailed;
	const loadTemplate = useCallback(
		(name: string) => {
			const location: TemplateReadLocation = supportsProjectTemplatePreview
				? { projectId: scopeProjectId, ...(previewRef ? { baseRef: previewRef } : {}) }
				: {};
			return getTransport().request("template.get", { ...location, name });
		},
		[scopeProjectId, previewRef, supportsProjectTemplatePreview],
	);
	const applyTemplate = useCallback(
		(template: ParsedTemplate) => {
			const transition = beginTemplateSlotSession(template);
			updatePromptDraft(transition.value, transition.session);
			focusPromptSelection(transition.selection.start, transition.selection.end);
		},
		[focusPromptSelection, updatePromptDraft],
	);
	const { pending: templatePending, pick: pickTemplate } = useTemplateCommandPicker({
		draft: prompt,
		contextKey: `${scopeProjectId}:${supportsProjectTemplatePreview ? "project" : "global"}:${previewRef ?? ""}`,
		load: loadTemplate,
		onApply: applyTemplate,
	});
	const slashCompletion = useSlashCommandCompletion({
		value: prompt,
		commands: [...skillCommands, ...templates.map(templateToSlashCommand)],
		onSelect: (command) => {
			if (command.source === "prompt") {
				void pickTemplate(command.name);
				return;
			}
			const next = selectedSlashCommandValue(command);
			updatePromptDraft(next, null);
			focusPromptSelection(next.length);
		},
	});
	const slashActive = slashCommandQuery(prompt) !== null;

	const prArgument = chat ? null : slashArgument(prompt, skillCommands);
	const prQuery =
		prArgument?.command.argumentCompletion === "pull-request" &&
		!isPullRequestArgumentComplete(prArgument.query)
			? prArgument.query
			: null;
	const pullRequests = usePullRequestCompletion(open && !chat ? selectedProjectId : null, prQuery);
	const prChipRef = useRef<HTMLButtonElement>(null);
	const backdropRef = useRef<HTMLDivElement>(null);
	const [prBase, setPrBase] = useState<{ number: number; baseRef: string } | null>(null);
	const pickPullRequest = (index: number) => {
		const pr = pullRequests?.pick(index);
		const argument = slashArgument(prompt, skillCommands);
		if (!pr || !argument) return;
		const next = replaceSlashArgument(prompt, argument, pr.url);
		updatePromptDraft(next, null);
		focusPromptSelection(next.length);
		baseChosenFor.current = selectedProjectId;
		setBaseRef(pr.baseRef);
		prefetchBase(pr.baseRef);
		setPrBase({ number: pr.number, baseRef: pr.baseRef });
	};
	const prCompletion = useArgumentCompletion({
		value: prompt,
		commands: skillCommands,
		itemCount: pullRequests?.optionCount ?? 0,
		isComplete: (argument) =>
			argument.command.argumentCompletion !== "pull-request" ||
			isPullRequestArgumentComplete(argument.query),
		onPick: pickPullRequest,
		onTab: () => prChipRef.current?.focus(),
	});
	const prMenuOpen = prCompletion.argument !== null && pullRequests !== null;
	const promptTint =
		prArgument && !slotSession
			? slashArgumentTint(
					prompt,
					prArgument,
					pullRequestReferenceOf(prArgument.query.split(/\s/)[0] ?? "")
						? (prArgument.query.split(/\s/)[0] ?? "").length
						: 0,
				)
			: null;

	const stepPromptSlot = (direction: 1 | -1) => {
		if (!slotSession) return;
		const transition = stepTemplateSlotSession(prompt, slotSession, direction);
		updatePromptDraft(transition.value, transition.session);
		focusPromptSelection(transition.selection.start, transition.selection.end);
	};

	useEffect(() => {
		if (!open) return;
		const opened = useAppStore.getState();
		setSelectedProjectId(
			projectId ?? selectRepoProjects(opened)[0]?.id ?? selectChatsContainer(opened)?.id ?? "",
		);
		updatePromptDraft(retryDraft?.kickoff?.text ?? initialPrompt ?? "", null);
		setTarget(initialTarget);
		setCreating(false);
		baseChosenFor.current = null;
		attachedImages.reset();
		const retryImages = retryDraft?.kickoff?.images ?? [];
		attachedImages.restore(
			retryImages.map((content) => ({
				name: i18n.t("chat.promptImages.fallbackName"),
				content,
			})),
		);
		hostDefaultAsked.current = false;
		setExplicitPair(false);
	}, [
		open,
		projectId,
		initialTarget,
		initialPrompt,
		retryDraft,
		updatePromptDraft,
		attachedImages.reset,
		attachedImages.restore,
	]);

	useEffect(() => {
		if (!open || chat) return;
		if (projects.some((p) => p.id === selectedProjectId)) return;
		onOpenChange(false);
		toast.info(i18n.t("panels.newWorkspace.projectClosed"));
	}, [open, chat, projects, selectedProjectId, onOpenChange]);

	const chooseTarget = (next: WorkspaceTarget) => {
		setTarget(next);
		if (next === "chat" || repoProjects.some((p) => p.id === selectedProjectId)) return;
		const first = repoProjects[0];
		if (first) setSelectedProjectId(first.id);
	};

	useEffect(() => {
		if (!open) return;
		setSkillCommands([]);
		setTemplates([]);
	}, [open, scopeProjectId, previewRef]);

	useEffect(() => {
		if (!open || previewPending) return;
		let cancelled = false;
		void slashCommandCatalogOrEmpty(() =>
			getTransport().request("skill.list", skillListParams(scopeProjectId, previewRef)),
		).then((commands) => {
			if (!cancelled) setSkillCommands(commands);
		});
		return () => {
			cancelled = true;
		};
	}, [open, previewPending, scopeProjectId, previewRef, catalogRefresh]);

	useEffect(() => {
		if (!open || !slashActive || previewPending) return;
		let cancelled = false;
		const location: TemplateReadLocation = supportsProjectTemplatePreview
			? { projectId: scopeProjectId, ...(previewRef ? { baseRef: previewRef } : {}) }
			: {};
		getTransport()
			.request("template.list", location)
			.then(({ templates: nextTemplates }) => {
				if (!cancelled) setTemplates(nextTemplates);
			})
			.catch(() => {
				if (!cancelled) setTemplates([]);
			});
		return () => {
			cancelled = true;
		};
	}, [
		open,
		previewPending,
		scopeProjectId,
		previewRef,
		catalogRefresh,
		slashActive,
		supportsProjectTemplatePreview,
	]);

	const trustSummary = useProjectTrustSummary(selectedProjectId, open && !chat);
	const repeatLocation = useMemo(
		() => ({ projectId: scopeProjectId, ...(previewRef ? { baseRef: previewRef } : {}) }),
		[scopeProjectId, previewRef],
	);

	const {
		models: allModels,
		refreshing: modelsRefreshing,
		refresh: onRefreshModels,
		fresh: catalogFresh,
	} = useModelCatalog(open);
	const hiddenModels = useAppStore((s) => s.hiddenModels);
	const visibleModels = useMemo(
		() => selectPickerModels(allModels, hiddenModels, []),
		[allModels, hiddenModels],
	);
	const models = useMemo(
		() => selectPickerModels(allModels, hiddenModels, [model]),
		[allModels, hiddenModels, model],
	);
	const modelPreferences = useModelPreferences(visibleModels);

	const applyHostDefault = useCallback(() => {
		let cancelled = false;
		const cancel = () => {
			cancelled = true;
		};
		pendingDefault.current?.();
		pendingDefault.current = cancel;
		setExplicitPair(false);
		getTransport()
			.request("model.default", {})
			.then((d) => {
				setHostDefault(d);
				if (cancelled) return;
				pendingDefault.current = null;
				setModel(d.model);
				setThinkingLevel(d.thinkingLevel);
			})
			.catch(() => {});
		return cancel;
	}, []);

	const defaultOption: DefaultPairOption = {
		resolved: hostDefault,
		active: !explicitPair,
		onSelect: () => {
			applyHostDefault();
		},
	};

	useEffect(() => {
		if (!open) return;
		const retryModel = retryDraft?.kickoff?.model;
		if (retryModel) {
			setModel(retryModel);
			setThinkingLevel(retryDraft?.kickoff?.thinkingLevel ?? "medium");
			setExplicitPair(true);
			return;
		}
		return applyHostDefault();
	}, [open, applyHostDefault, retryDraft]);

	useEffect(() => {
		if (!open || !model) return;
		const next = reconcileModel(allModels, model, catalogFresh);
		if (next === null) return;
		if (next !== "unavailable") {
			if (next !== model) setModel(next);
			return;
		}
		if (hostDefaultAsked.current) return;
		hostDefaultAsked.current = true;
		return applyHostDefault();
	}, [open, allModels, model, catalogFresh, applyHostDefault]);

	useEffect(() => {
		if (!open || !model) return;
		if (model.thinkingLevels.includes(thinkingLevel)) return;
		let cancelled = false;
		getTransport()
			.request("model.clampThinking", {
				provider: model.provider,
				id: model.id,
				level: thinkingLevel,
			})
			.then((r) => {
				if (!cancelled) setThinkingLevel(r.level);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [open, model, thinkingLevel]);

	const submitEnabled = !creating && !templatePending && attachedImages.pending === 0;

	const uploadFiles = async (): Promise<string[] | null> => {
		if (attachedImages.files.length === 0) return [];
		const upload = new AbortController();
		const release = attachedImages.holdForUpload(upload);
		const paths = await uploadPromptFiles(null, attachedImages.files, {
			signal: upload.signal,
			onCopied: attachedImages.markCopied,
		}).catch((error: unknown) => {
			if (!upload.signal.aborted) toast.error(attachmentFailureText(error));
			return null;
		});
		release();
		return paths;
	};

	const create = async () => {
		if (!submitEnabled) return;
		setCreating(true);
		const paths = await uploadFiles();
		if (paths === null) {
			setCreating(false);
			return;
		}
		const text = withAttachedFiles(finalizeTemplateSlotSession(prompt, slotSession).trim(), paths);
		const attachments = attachedImages.images.map(({ name, content }) => ({ name, content }));
		if (target === "chat") {
			const started = await startProjectlessChat({
				text,
				images: attachments,
				...(model && explicitPair ? { model: { model, thinkingLevel } } : {}),
			});
			setCreating(false);
			if (started) onOpenChange(false);
			return;
		}
		let workspace: Workspace;
		if (target === "default") {
			const def = await enterDefaultWorkspace(selectedProjectId);
			if (!def) {
				setCreating(false);
				return;
			}
			workspace = def;
		} else if (protocolVersion !== null && protocolVersion >= WORKSPACE_CREATION_PROTOCOL_VERSION) {
			const kickoff = {
				text,
				...(attachments.length > 0 ? { images: attachments.map((a) => a.content) } : {}),
				...(model && explicitPair ? { model, thinkingLevel } : {}),
			};
			const started = async () =>
				getTransport().request("workspace.startCreate", {
					projectId: selectedProjectId,
					...(baseRef ? { baseRef } : {}),
					kickoff,
				});
			const creation = await started().catch((err: unknown) => {
				toast.error(errorText(err), t("panels.newWorkspace.createFailed"));
				setCreating(false);
				return null;
			});
			if (!creation) return;
			const store = useAppStore.getState();
			store.applyWorkspaceCreation(creation, { text, attachments });
			void refreshProjectWorkspaces(creation.projectId).catch(() => {});
			store.selectCreation(creation.id);
			onOpenChange(false);
			return;
		} else {
			const createWorktree = async () =>
				getTransport().request("workspace.create", {
					projectId: selectedProjectId,
					...(baseRef ? { baseRef } : {}),
				});
			const created = await createWorktree().catch((err: unknown) => {
				toast.error(errorText(err), t("panels.newWorkspace.createFailed"));
				setCreating(false);
				return null;
			});
			if (!created) return;
			workspace = created;
		}

		const store = useAppStore.getState();
		if (target === "worktree") {
			void refreshProjectWorkspaces(workspace.projectId).catch(() => {});
			store.activateWorkspace(workspace);
		}
		onOpenChange(false);

		store.beginChatStart(workspace.id);
		const startChat = async () => {
			const { result: session, syncedTick } = await createSessionWithSkillBaseline({
				workspaceId: workspace.id,
				...(model && explicitPair ? { model, thinkingLevel } : {}),
			});
			store.openChatSession(
				workspace.id,
				session.sessionId,
				session.model,
				session.thinkingLevel,
				syncedTick,
			);
			if (!text && attachments.length === 0) return;
			store.appendUserMessage(
				session.sessionId,
				text,
				attachments.length > 0 ? attachments : undefined,
			);
			getTransport()
				.request("session.prompt", {
					sessionId: session.sessionId,
					text,
					...(attachments.length > 0 ? { images: attachments.map((a) => a.content) } : {}),
				})
				.catch((err) => store.appendErrorTurn(session.sessionId, errorText(err)));
		};
		await startChat()
			.catch((err: unknown) =>
				toast.error(errorText(err), t("panels.newWorkspace.chatStartFailed")),
			)
			.finally(() => useAppStore.getState().endChatStart(workspace.id));
	};

	const trustProject = async (notice: Extract<ProjectTrustNotice, { kind: "untrusted" }>) => {
		if (trusting) return;
		setTrusting(true);
		const trust = async () => {
			const updated = await getTransport().request(
				"project.setTrust",
				trustGrantParams(selectedProjectId, notice),
			);
			useAppStore.getState().applyProjectUpdated(updated);
			setCatalogRefresh((n) => n + 1);
		};
		await trust()
			.catch((err: unknown) => toast.error(errorText(err), t("panels.newWorkspace.trustFailed")))
			.finally(() => setTrusting(false));
	};

	const selectedProject = projects.find((p) => p.id === selectedProjectId);
	const trustNotice = deriveProjectTrustNotice(chat ? undefined : selectedProject, trustSummary);
	const trustEnables = trustNotice.kind === "untrusted" ? trustEnablesText(t, trustNotice) : null;
	const isolated = target === "worktree";

	const seededPrompt = retryDraft?.kickoff?.text ?? initialPrompt ?? "";
	const requestOpenChange = (next: boolean) => {
		if (!next && shouldConfirmDiscard(prompt, seededPrompt, creating)) {
			setConfirmDiscard(true);
			return;
		}
		onOpenChange(next);
	};

	return (
		<Dialog open={open} onOpenChange={requestOpenChange}>
			<DialogContent
				size="lg"
				ref={setDialogEl}
				hideClose
				data-testid="new-workspace-dialog"
				className="gap-12 overflow-visible p-12"
				onEscapeKeyDown={(event) => {
					if (attachedImages.uploading) {
						event.preventDefault();
						attachedImages.cancelUpload();
						return;
					}
					if (prMenuOpen) {
						event.preventDefault();
						prCompletion.dismiss();
						return;
					}
					if (slashCompletion.open) {
						event.preventDefault();
						slashCompletion.dismiss();
						return;
					}
					if (!slotSession) return;
					event.preventDefault();
					updatePromptDraft(prompt, null);
				}}
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					promptRef.current?.focus();
				}}
			>
				<div className="-mx-12 -mt-12 -mb-2 flex min-h-0 flex-1 flex-col gap-12 overflow-y-auto px-12 pt-12 pb-2">
					<DialogHeader>
						<DialogTitle>
							{chat
								? t("panels.newWorkspace.titleChat")
								: isolated
									? t("panels.newWorkspace.titleIsolated")
									: t("panels.newWorkspace.titleDefault")}
						</DialogTitle>
						<DialogDescription>
							{chat
								? t("panels.newWorkspace.descriptionChat")
								: isolated
									? t("panels.newWorkspace.descriptionIsolated")
									: t("panels.newWorkspace.descriptionDefault")}
						</DialogDescription>
					</DialogHeader>

					<fieldset
						data-testid="ws-target"
						className="flex w-fit max-w-full flex-wrap items-center gap-2 rounded-md border border-control-border-default bg-control-bg p-2"
					>
						<legend className="sr-only">{t("panels.newWorkspace.targetLegend")}</legend>
						{repoProjects.length > 0 ? (
							<>
								<TargetOption
									icon={GitBranch}
									label={t("panels.newWorkspace.targetIsolated")}
									name={targetGroupName}
									active={isolated}
									testid="ws-target-worktree"
									onSelect={() => chooseTarget("worktree")}
								/>
								<TargetOption
									icon={House}
									label={t("panels.newWorkspace.targetDefault")}
									name={targetGroupName}
									active={target === "default"}
									testid="ws-target-default"
									onSelect={() => chooseTarget("default")}
								/>
							</>
						) : null}
						{canChat ? (
							<TargetOption
								icon={RiChat3Line}
								label={t("panels.newWorkspace.targetChat")}
								name={targetGroupName}
								active={chat}
								testid="ws-target-chat"
								onSelect={() => chooseTarget("chat")}
							/>
						) : null}
					</fieldset>

					<div className="flex flex-wrap items-center gap-8">
						{chat ? null : (
							<ProjectPicker
								projects={repoProjects}
								current={selectedProject?.name ?? t("panels.newWorkspace.projectFallback")}
								container={dialogEl}
								onSelect={setSelectedProjectId}
							/>
						)}
						{isolated ? (
							<BranchPicker
								branches={branches}
								failed={branchesFailed}
								selected={baseRef}
								label={t("panels.newWorkspace.baseLabel")}
								testid="ws-branch-picker"
								triggerClassName={`${PILL} max-w-[220px]`}
								refreshing={refreshing}
								container={dialogEl}
								onSelect={selectBaseRef}
								onRefresh={refreshBranches}
							/>
						) : null}
						{isolated && prBase && prBase.baseRef === baseRef ? (
							<span data-testid="ws-base-from-pr" className="text-primary tr-text-metadata">
								{t("panels.newWorkspace.fromPullRequest", { number: prBase.number })}
							</span>
						) : null}
						{chat ? null : (
							<SkillsButton
								onOpen={() => setManageSkills(true)}
								testId="ws-manage-skills"
								className="ml-auto"
							/>
						)}
					</div>

					{trustNotice.kind === "untrusted" ? (
						<div
							data-testid="ws-trust-notice"
							className="flex w-full flex-col gap-8 rounded-sm border border-feedback-warning-muted bg-container-elevated-bg px-12 py-8 text-left"
						>
							<div className="flex items-start gap-8">
								<TriangleAlert
									className="mt-2 size-14 shrink-0 text-feedback-warning"
									aria-hidden
								/>
								<span className="flex min-w-0 flex-1 flex-col gap-2">
									<span className="tr-text-ui text-text-default">
										{untrustedNoticeText(t, trustNotice)} {t("panels.newWorkspace.trustUnaffected")}
									</span>
									{trustEnables ? (
										<span className="text-text-muted tr-text-metadata">{trustEnables}</span>
									) : null}
								</span>
							</div>
							<div className="flex justify-end">
								<Button
									variant="outline"
									size="m"
									data-testid="ws-trust-project"
									disabled={trusting}
									onClick={() => void trustProject(trustNotice)}
								>
									{t("panels.newWorkspace.trustProject")}
								</Button>
							</div>
						</div>
					) : null}
					{promptNote ? (
						<p
							data-testid="ws-prompt-note"
							className="flex items-start gap-8 rounded-sm border border-primary-muted bg-clip-padding bg-primary-subtle px-12 py-8 text-left text-text-muted tr-text-metadata"
						>
							<Sparkles className="mt-2 size-14 shrink-0 text-primary" />
							<span className="min-w-0 wrap-anywhere">{promptNote}</span>
						</p>
					) : null}
					<PromptImageChips
						controller={attachedImages}
						testId="ws-prompt-images"
						filesTo="dataDir"
						locked={creating}
						onField={() => promptRef.current?.focus()}
					/>
				</div>

				<div className="relative shrink-0">
					<div className="relative">
						{promptTint ? (
							<div
								ref={backdropRef}
								data-testid="ws-prompt-tint"
								aria-hidden
								className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm border border-transparent bg-control-bg"
							>
								<div className="w-full whitespace-pre-wrap break-words px-12 py-8 tr-text-ui">
									{promptTint.map((segment) => (
										<span
											key={segment.start}
											data-tint={segment.tone === "plain" ? undefined : segment.tone}
											className={cn("text-transparent", promptTintClass(segment.tone))}
										>
											{segment.text}
										</span>
									))}
								</div>
							</div>
						) : null}
						<Textarea
							ref={promptRef}
							data-testid="ws-prompt"
							value={prompt}
							disabled={creating}
							onScroll={(event) => {
								if (backdropRef.current)
									backdropRef.current.scrollTop = event.currentTarget.scrollTop;
							}}
							{...attachmentPasteDropHandlers(attachedImages, toast.info)}
							onChange={(e) => {
								const next = e.target.value;
								const nextSlotSession = slotSession
									? applyTemplateSlotEdit(prompt, next, e.target.selectionStart, slotSession)
									: null;
								updatePromptDraft(next, nextSlotSession);
							}}
							placeholder={t("panels.newWorkspace.promptPlaceholder")}
							spellCheck={false}
							rows={6}
							className={cn("relative min-h-[160px]", promptTint && "bg-transparent")}
							onKeyDown={(e) => {
								if (isImeComposing(e.nativeEvent)) return;
								if (slotSession && !slashCompletion.open) {
									if (e.key === "Tab") {
										e.preventDefault();
										e.stopPropagation();
										stepPromptSlot(e.shiftKey ? -1 : 1);
										return;
									}
									if (e.key === "Escape") {
										e.preventDefault();
										e.stopPropagation();
										updatePromptDraft(prompt, null);
										return;
									}
								}
								if (prMenuOpen && prCompletion.handleKeyDown(e)) return;
								if (slashCompletion.handleKeyDown(e)) return;
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									if (submitEnabled && !e.repeat) void create();
								}
							}}
						/>
					</div>
					{prMenuOpen && pullRequests ? (
						<PullRequestCompletionMenu
							completion={pullRequests}
							activeIndex={prCompletion.activeIndex}
							onPick={pickPullRequest}
							onHover={prCompletion.setActiveIndex}
							firstChipRef={prChipRef}
							onLeaveFilters={() => promptRef.current?.focus()}
							anchor={promptRef}
							container={dialogEl}
						/>
					) : slashCompletion.open ? (
						<SlashCommandMenu
							commands={slashCompletion.matches}
							activeIndex={slashCompletion.activeIndex}
							onSelect={slashCompletion.pick}
							className="absolute bottom-full left-8 z-50 mb-4"
						/>
					) : slotSession ? (
						<TemplateSlotHint
							activeIndex={slotSession.activeIndex}
							count={slotSession.slots.length}
							onNext={() => stepPromptSlot(1)}
							className="absolute bottom-full left-8 z-50 mb-4"
						/>
					) : prompt.trim() && isolated ? (
						<p
							data-testid="workspace-naming-hint"
							className="px-4 text-text-muted tr-text-metadata"
						>
							{t("panels.newWorkspace.namingHint")}
						</p>
					) : previewRef ? (
						<p className="mt-4 text-text-muted tr-text-metadata">
							<T
								i18nKey="panels.newWorkspace.slashHintRef"
								values={{ ref: previewRef }}
								components={[
									<span key="slash" className="tr-code-text" />,
									<span key="ref" className="tr-code-text" />,
								]}
							/>
						</p>
					) : (
						<p className="mt-4 text-text-muted tr-text-metadata">
							<T
								i18nKey="panels.newWorkspace.slashHint"
								components={[<span key="slash" className="tr-code-text" />]}
							/>
						</p>
					)}
				</div>

				<RepeatHintSlot
					draft={prompt}
					location={repeatLocation}
					lastSent={null}
					className="shrink-0"
					onUseCommand={(command) => {
						updatePromptDraft(command, null);
						focusPromptSelection(command.length, command.length);
					}}
					onCommandsChanged={() => setCatalogRefresh((n) => n + 1)}
				/>

				<div className="flex shrink-0 flex-wrap items-center gap-8">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-8">
						<AttachFilesButton
							testId="ws-attach"
							disabled={creating}
							onFiles={attachedImages.addFiles}
							onPicked={() => promptRef.current?.focus()}
						/>
						<ModelEffortPicker
							models={models}
							current={model}
							level={thinkingLevel}
							refreshing={modelsRefreshing}
							onRefresh={onRefreshModels}
							onSelect={({ model: next, level }) => {
								pickExplicitly();
								setModel(next);
								if (level) setThinkingLevel(level);
							}}
							onSelectLevel={(level) => {
								pickExplicitly();
								setThinkingLevel(level);
							}}
							preferences={modelPreferences}
							defaultOption={defaultOption}
							container={dialogEl}
							className="max-w-full"
						/>
					</div>
					<Button
						variant="primary"
						size="l"
						data-testid="create-workspace"
						disabled={!submitEnabled}
						loading={creating}
						onClick={() => void create()}
						className="shrink-0"
					>
						{creating ? (
							isolated ? (
								t("panels.newWorkspace.creating")
							) : (
								t("panels.newWorkspace.starting")
							)
						) : (
							<>
								{isolated ? t("panels.newWorkspace.create") : t("panels.newWorkspace.start")}
								<span className="inline-flex h-16 min-w-16 items-center justify-center rounded-sm bg-on-primary-soft px-4 tr-code-text">
									↵
								</span>
							</>
						)}
					</Button>
				</div>
				<SkillsDialog
					projectId={scopeProjectId}
					open={manageSkills}
					onOpenChange={setManageSkills}
				/>
				<ConfirmDialog
					open={confirmDiscard}
					onOpenChange={setConfirmDiscard}
					title={t("panels.newWorkspace.discardTitle")}
					description={t("panels.newWorkspace.discardDescription")}
					confirmLabel={t("panels.newWorkspace.discardConfirm")}
					cancelLabel={t("panels.newWorkspace.discardKeep")}
					destructive
					confirmTestId="new-workspace-discard-confirm"
					onConfirm={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function TargetOption({
	icon: Icon,
	label,
	name,
	active,
	testid,
	onSelect,
}: {
	icon: LucideIcon;
	label: string;
	name: string;
	active: boolean;
	testid: string;
	onSelect: () => void;
}) {
	return (
		<label
			data-testid={testid}
			data-active={active}
			className={cn(
				"flex h-32 cursor-pointer items-center gap-8 rounded-sm px-12 tr-text-ui transition-colors has-[:focus-visible]:focus-ring-inset",
				active ? "bg-primary-subtle text-primary" : "text-text-muted hover:text-text-default",
			)}
		>
			<input type="radio" name={name} className="sr-only" checked={active} onChange={onSelect} />
			<Icon className="size-14 shrink-0" />
			{label}
		</label>
	);
}

function ProjectPicker({
	projects,
	current,
	container,
	onSelect,
}: {
	projects: { id: string; name: string }[];
	current: string;
	container: HTMLElement | null;
	onSelect: (projectId: string) => void;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				data-testid="ws-project-picker"
				data-open={open}
				className={`${PILL} max-w-[180px]`}
			>
				<span className="flex size-[18px] shrink-0 items-center justify-center rounded-sm bg-primary">
					<Box className="size-12 text-text-on-primary" />
				</span>
				<span className="truncate">{current}</span>
				<ChevronDown className="size-16 shrink-0 text-text-muted" />
			</PopoverTrigger>
			<PopoverContent
				align="start"
				container={container}
				collisionBoundary={container}
				className="flex w-320 flex-col p-0"
			>
				<Command label={t("panels.newWorkspace.searchProjects")} className={COMMAND_PICKER}>
					<CommandInput placeholder={t("panels.newWorkspace.searchProjects")} />
					<CommandList>
						<CommandEmpty>{t("panels.newWorkspace.noProjects")}</CommandEmpty>
						<CommandGroup>
							{projects.map((p) => (
								<CommandItem
									key={p.id}
									value={p.name}
									data-testid="ws-project-option"
									onSelect={() => {
										onSelect(p.id);
										setOpen(false);
									}}
								>
									<Box className="size-14 shrink-0 text-text-muted" />
									<span className="truncate">{p.name}</span>
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
