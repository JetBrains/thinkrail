import {
	RiDeleteBin6Line,
	RiFileCopyLine,
	RiFileTextLine,
	RiFolderOpenLine,
} from "@remixicon/react";
import type {
	SubagentCeilingOverride,
	SubagentDefinitionFile,
	SubagentDefinitions,
	SubagentDraft,
	SubagentFileScope,
	SubagentInspection,
	SubagentLimitField,
	SubagentProblem,
	SubagentSource,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { type ReactNode, useEffect, useState } from "react";
import { SettingsLine, SettingsNotice, SettingsPage } from "@/settingsKit";
import { SettingsSection, selectSupportsIsolated, toast, useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { AgentEditor, type AgentScopeField } from "./AgentEditor";
import {
	loweredSettingId,
	type NameIssue,
	nameIssue,
	problemText,
	sameDraft,
	uniqueName,
	worktreeRelative,
} from "./agentDraft";
import { ConfirmDialog } from "./ConfirmDialog";
import { EffectiveCapabilities } from "./EffectiveCapabilities";
import { openFileInTab } from "./openTabs";

export interface NewAgentSeed {
	draft: SubagentDraft;
	scope: SubagentFileScope;
	problems?: SubagentProblem[];
	dropped?: { key: string; reason: string }[];
}

export type AgentTarget =
	| { kind: "file"; path: string }
	| { kind: "builtin"; name: string }
	| { kind: "new"; seed: NewAgentSeed };

export type SaveFailure = { kind: "changed" } | { kind: "error"; message: string };

export interface AgentEditorPageProps {
	title: string;
	back: { label: string; onBack: () => void; returnTo?: string | undefined };
	source: SubagentSource | "new";
	path?: string | undefined;
	draft: SubagentDraft;
	editable: boolean;
	dirty: boolean;
	saving: boolean;
	nameIssue: NameIssue | null;
	inspection: SubagentInspection | null;
	inspecting: boolean;
	scope?: AgentScopeField | undefined;
	projectUntrusted: boolean;
	dropped?: readonly { key: string; reason: string }[] | undefined;
	notes?: readonly SubagentProblem[] | undefined;
	failure: SaveFailure | null;
	agentNames: readonly string[];
	settingFor: (field: SubagentLimitField) => string | undefined;
	onChange: (draft: SubagentDraft) => void;
	onSave: () => void;
	onRevert: () => void;
	onReload: () => void;
	onOverwrite: () => void;
	onOpenFile?: (() => void) | undefined;
	onDuplicate: () => void;
	onDelete?: (() => void) | undefined;
	onOpenSetting: (settingId: string) => void;
}

function blocking(problems: readonly SubagentProblem[]): boolean {
	return problems.length > 0;
}

export function AgentEditorPage(props: AgentEditorPageProps) {
	const t = useT();
	const isolatedSupported = useAppStore(selectSupportsIsolated);
	const { draft, editable, inspection, failure } = props;
	const problems = inspection?.problems ?? [];
	const missingModel = draft.model !== undefined && !draft.model.trim();
	const invalid = props.nameIssue !== null || blocking(problems) || missingModel;
	const isNew = props.source === "new";
	const header: ReactNode =
		props.source === "builtin" ? (
			<SettingsNotice
				variant="info"
				rowId="agent-builtin"
				testId="agent-builtin-notice"
				action={
					<Button
						variant="primary"
						size="s"
						tabIndex={0}
						iconLeft={RiFileCopyLine}
						data-testid="agent-duplicate"
						onClick={props.onDuplicate}
					>
						{t("settings.agents.duplicateToCustomize")}
					</Button>
				}
			>
				{t("settings.agents.builtinReadOnly")}
			</SettingsNotice>
		) : props.path ? (
			<SettingsLine rowId="agent-header" className="flex flex-wrap items-center gap-8 py-8">
				<code
					data-testid="agent-path"
					className="min-w-0 flex-1 wrap-anywhere tr-code-text-small text-text-muted"
				>
					{props.path}
				</code>
				{props.onOpenFile ? (
					<Button
						variant="outline"
						size="s"
						tabIndex={0}
						iconLeft={props.source === "project" ? RiFileTextLine : RiFolderOpenLine}
						data-testid="agent-open-file"
						onClick={props.onOpenFile}
					>
						{t(
							props.source === "project"
								? "settings.agents.openFile"
								: "settings.agents.showInFolder",
						)}
					</Button>
				) : null}
				<Button
					variant="outline"
					size="s"
					tabIndex={0}
					iconLeft={RiFileCopyLine}
					data-testid="agent-duplicate"
					onClick={props.onDuplicate}
				>
					{t("settings.agents.duplicate")}
				</Button>
				{props.onDelete ? (
					<Button
						variant="outline"
						tone="danger"
						size="s"
						tabIndex={0}
						iconLeft={RiDeleteBin6Line}
						data-testid="agent-delete"
						onClick={props.onDelete}
					>
						{t("common.delete")}
					</Button>
				) : null}
			</SettingsLine>
		) : null;
	return (
		<SettingsPage
			testId="settings-agent-detail"
			title={props.title}
			description={t(
				isNew ? "settings.agents.newDescription" : "settings.agents.detailDescription",
			)}
			back={props.back}
		>
			{header}
			{props.projectUntrusted ? (
				<SettingsNotice variant="info" testId="agent-untrusted-notice">
					{t("settings.agents.untrustedSave")}
				</SettingsNotice>
			) : null}
			{props.dropped && props.dropped.length > 0 ? (
				<SettingsNotice variant="info" testId="agent-dropped-notice">
					<span className="block">{t("settings.agents.importDropped")}</span>
					{props.dropped.map((field) => (
						<span key={field.key} className="block tr-text-metadata text-text-muted">
							<code className="tr-code-text-small">{field.key}</code> · {field.reason}
						</span>
					))}
				</SettingsNotice>
			) : null}
			{props.notes && props.notes.length > 0 ? (
				<SettingsNotice variant="info" testId="agent-notes-notice">
					<span className="block">{t("settings.agents.generatedNotes")}</span>
					{props.notes.map((problem) => (
						<span
							key={`${problem.code}:${problem.key ?? ""}`}
							className="block tr-text-metadata text-text-muted"
						>
							{problemText(t, problem)}
						</span>
					))}
				</SettingsNotice>
			) : null}
			<AgentEditor
				draft={draft}
				onChange={editable ? props.onChange : undefined}
				scope={props.scope}
				nameIssue={props.nameIssue}
				problems={problems}
				agentNames={props.agentNames}
				isolated={isolatedSupported}
			/>
			{problems.some(
				(problem) => problem.key === undefined && problem.code !== "missing-prompt",
			) ? (
				<SettingsNotice variant="error" testId="agent-problems">
					{problems
						.filter((problem) => problem.key === undefined && problem.code !== "missing-prompt")
						.map((problem) => (
							<span key={problem.code} className="block">
								{problemText(t, problem)}
							</span>
						))}
				</SettingsNotice>
			) : null}
			<EffectiveCapabilities
				preview={inspection?.preview ?? null}
				loading={props.inspecting}
				settingFor={props.settingFor}
				onOpenSetting={props.onOpenSetting}
			/>
			{failure?.kind === "changed" ? (
				<SettingsNotice
					variant="error"
					rowId="agent-changed"
					testId="agent-changed-notice"
					action={
						<>
							<Button
								variant="outline"
								size="s"
								tabIndex={0}
								data-testid="agent-reload"
								onClick={props.onReload}
							>
								{t("settings.agents.reload")}
							</Button>
							<Button
								variant="outline"
								tone="danger"
								size="s"
								tabIndex={0}
								data-testid="agent-overwrite"
								onClick={props.onOverwrite}
							>
								{t("settings.agents.overwrite")}
							</Button>
						</>
					}
				>
					{t("settings.agents.changedOnDisk")}
				</SettingsNotice>
			) : failure?.kind === "error" ? (
				<SettingsNotice variant="error" testId="agent-save-error">
					<span className="break-words">{failure.message}</span>
				</SettingsNotice>
			) : null}
			{editable ? (
				<SettingsLine rowId="agent-actions" className="flex flex-wrap items-center gap-8 py-8">
					<Button
						variant="primary"
						size="m"
						tabIndex={0}
						data-testid="agent-save"
						loading={props.saving}
						disabled={(!props.dirty && !isNew) || invalid}
						onClick={props.onSave}
					>
						{t(isNew ? "settings.agents.create" : "settings.agents.save")}
					</Button>
					<Button
						variant="outline"
						size="m"
						tabIndex={0}
						data-testid="agent-revert"
						disabled={!props.dirty || props.saving}
						onClick={props.onRevert}
					>
						{t(isNew ? "settings.agents.discard" : "settings.agents.revert")}
					</Button>
				</SettingsLine>
			) : null}
		</SettingsPage>
	);
}

type Loaded = { file: SubagentDefinitionFile } | "loading" | "failed";

function InvalidAgentPage({
	back,
	path,
	problems,
	onOpenFile,
	onDelete,
}: {
	back: AgentEditorPageProps["back"];
	path: string | undefined;
	problems: readonly SubagentProblem[];
	onOpenFile: (() => void) | undefined;
	onDelete: (() => void) | undefined;
}) {
	const t = useT();
	return (
		<SettingsPage
			testId="settings-agent-detail"
			title={t("settings.agents.invalidTitle")}
			description={t("settings.agents.invalidDescription")}
			back={back}
		>
			<SettingsLine rowId="agent-header" className="flex flex-wrap items-center gap-8 py-8">
				<code
					data-testid="agent-path"
					className="min-w-0 flex-1 wrap-anywhere tr-code-text-small text-text-muted"
				>
					{path}
				</code>
				{onOpenFile ? (
					<Button
						variant="outline"
						size="s"
						tabIndex={0}
						iconLeft={RiFileTextLine}
						data-testid="agent-open-file"
						onClick={onOpenFile}
					>
						{t("settings.agents.openFile")}
					</Button>
				) : null}
				{onDelete ? (
					<Button
						variant="outline"
						tone="danger"
						size="s"
						tabIndex={0}
						iconLeft={RiDeleteBin6Line}
						data-testid="agent-delete"
						onClick={onDelete}
					>
						{t("common.delete")}
					</Button>
				) : null}
			</SettingsLine>
			<SettingsNotice variant="error" testId="agent-problems">
				{problems.map((problem) => (
					<span key={`${problem.code}:${problem.key ?? ""}`} className="block">
						{problemText(t, problem)}
					</span>
				))}
			</SettingsNotice>
		</SettingsPage>
	);
}

function useInspection(
	workspaceId: string | undefined,
	draft: SubagentDraft | null,
	path: string | undefined,
): { inspection: SubagentInspection | null; inspecting: boolean } {
	const key = draft === null ? null : JSON.stringify([workspaceId, path, draft]);
	const [result, setResult] = useState<{ key: string; inspection: SubagentInspection } | null>(
		null,
	);
	useEffect(() => {
		if (key === null || draft === null) return;
		let active = true;
		const timer = setTimeout(() => {
			getTransport()
				.request("subagent.inspect", {
					...(workspaceId ? { workspaceId } : {}),
					draft,
					...(path ? { path } : {}),
				})
				.then(
					(inspection) => {
						if (active) setResult({ key, inspection });
					},
					() => {},
				);
		}, 250);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [key, workspaceId, draft, path]);
	const fresh = result?.key === key ? result.inspection : null;
	return { inspection: fresh ?? result?.inspection ?? null, inspecting: fresh === null };
}

export function AgentDetail({
	target,
	workspaceId,
	definitions,
	worktreePath,
	ceilingOverride,
	back,
	onSaved,
	onDeleted,
	onDuplicate,
}: {
	target: AgentTarget;
	workspaceId: string | undefined;
	definitions: SubagentDefinitions | null;
	worktreePath: string | undefined;
	ceilingOverride: SubagentCeilingOverride | undefined;
	back: { label: string; onBack: () => void; returnTo?: string | undefined };
	onSaved: (path: string) => void;
	onDeleted: () => void;
	onDuplicate: (seed: NewAgentSeed) => void;
}) {
	const t = useT();
	const [attempt, setAttempt] = useState(0);
	const [loaded, setLoaded] = useState<{ key: string; value: Loaded } | null>(null);
	const loadKey = target.kind === "new" ? null : `${JSON.stringify(target)}:${attempt}`;
	useEffect(() => {
		if (target.kind === "new" || loadKey === null) return;
		let active = true;
		const params =
			target.kind === "file"
				? { ...(workspaceId ? { workspaceId } : {}), path: target.path }
				: { name: target.name };
		getTransport()
			.request("subagent.get", params)
			.then(
				(file) => {
					if (active) setLoaded({ key: loadKey, value: { file } });
				},
				() => {
					if (active) setLoaded({ key: loadKey, value: "failed" });
				},
			);
		return () => {
			active = false;
		};
	}, [loadKey, target, workspaceId]);
	const current: Loaded =
		target.kind === "new"
			? {
					file: {
						source: target.seed.scope,
						draft: target.seed.draft,
						problems: target.seed.problems ?? [],
					},
				}
			: loaded?.key === loadKey
				? loaded.value
				: "loading";
	const file = typeof current === "object" ? current.file : null;
	const base = file?.draft ?? null;
	const [edit, setEdit] = useState<{ base: SubagentDraft; draft: SubagentDraft } | null>(null);
	const draft = edit && base && edit.base === base ? edit.draft : base;
	const [scope, setScope] = useState<SubagentFileScope>(
		target.kind === "new" ? target.seed.scope : "personal",
	);
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<SaveFailure | null>(null);
	const [deleting, setDeleting] = useState(false);
	const path = target.kind === "file" ? target.path : undefined;
	const { inspection, inspecting } = useInspection(workspaceId, draft, path);

	const remove = () => {
		if (!path) return;
		getTransport()
			.request("subagent.delete", {
				...(workspaceId ? { workspaceId } : {}),
				path,
				...(file?.version ? { expectedVersion: file.version } : {}),
			})
			.then(onDeleted, (err: unknown) =>
				setFailure(
					wsErrorCode(err) === "AGENT_CHANGED_ON_DISK"
						? { kind: "changed" }
						: { kind: "error", message: errorText(err) },
				),
			);
	};

	const openFile = () => {
		if (!path || !file) return;
		if (file.source === "project") {
			const relative = worktreeRelative(path, worktreePath);
			if (!workspaceId || !relative) return;
			void openFileInTab(workspaceId, relative, "keep");
			useAppStore.getState().closeSettings();
			return;
		}
		getTransport()
			.request("subagent.reveal", { path })
			.catch((err: unknown) => toast.error(errorText(err), t("settings.agents.revealFailed")));
	};
	const canOpen =
		path !== undefined &&
		file !== null &&
		(file.source !== "project" || worktreeRelative(path, worktreePath) !== undefined);
	const confirmDelete = (
		<ConfirmDialog
			open={deleting}
			onOpenChange={setDeleting}
			title={t("settings.agents.deleteTitle", { name: base?.name ?? path ?? "" })}
			description={t("settings.agents.deleteDescription", { path: path ?? "" })}
			confirmLabel={t("common.delete")}
			destructive
			confirmTestId="agent-delete-confirm"
			onConfirm={remove}
		/>
	);

	if (file && (draft === null || base === null)) {
		return (
			<>
				<InvalidAgentPage
					back={back}
					path={path}
					problems={file.problems}
					onOpenFile={canOpen ? openFile : undefined}
					onDelete={path ? () => setDeleting(true) : undefined}
				/>
				{confirmDelete}
			</>
		);
	}
	if (!file || draft === null || base === null) {
		return (
			<SettingsPage
				testId="settings-agent-detail"
				title={target.kind === "builtin" ? target.name : t("settings.agents.loadingAgent")}
				back={back}
			>
				{current === "failed" ? (
					<SettingsNotice
						variant="error"
						rowId="agent-load-failed"
						testId="agent-load-failed"
						action={
							<Button
								variant="outline"
								size="s"
								tabIndex={0}
								onClick={() => setAttempt((value) => value + 1)}
							>
								{t("common.retry")}
							</Button>
						}
					>
						{t("settings.agents.loadAgentFailed")}
					</SettingsNotice>
				) : (
					<SkeletonRows rows={6} />
				)}
			</SettingsPage>
		);
	}

	const source = target.kind === "new" ? "new" : file.source;
	const fileScope: SubagentFileScope =
		target.kind === "new" ? scope : file.source === "project" ? "project" : "personal";
	const agents = definitions?.agents ?? [];
	const builtins = new Set(
		agents.filter((entry) => entry.source === "builtin").map((entry) => entry.name),
	);
	const taken = new Set(
		agents
			.filter(
				(entry) =>
					entry.source === fileScope || (fileScope === "project" && entry.source === "personal"),
			)
			.map((entry) => entry.name),
	);
	const issue =
		target.kind === "builtin"
			? null
			: nameIssue(draft.name, {
					builtins,
					taken,
					...(target.kind === "file" ? { original: base.name } : {}),
				});
	const dirty = !sameDraft(draft, base);
	const projectUntrusted =
		fileScope === "project" && target.kind !== "builtin" && definitions?.projectTrusted === false;

	const save = (overwrite = false) => {
		setSaving(true);
		setFailure(null);
		getTransport()
			.request("subagent.save", {
				...(workspaceId ? { workspaceId } : {}),
				scope: fileScope,
				draft,
				...(path ? { path } : {}),
				...(!overwrite && file.version ? { expectedVersion: file.version } : {}),
			})
			.then(
				(saved) => {
					setSaving(false);
					setEdit(null);
					toast.success(t("settings.agents.saved", { name: draft.name.trim() }));
					onSaved(saved.path);
					if (target.kind === "file") setAttempt((value) => value + 1);
				},
				(err: unknown) => {
					setSaving(false);
					setFailure(
						wsErrorCode(err) === "AGENT_CHANGED_ON_DISK"
							? { kind: "changed" }
							: { kind: "error", message: errorText(err) },
					);
				},
			);
	};

	const allNames = new Set(agents.map((entry) => entry.name));
	return (
		<>
			<AgentEditorPage
				title={target.kind === "new" ? t("settings.agents.newTitle") : base.name}
				back={back}
				source={source}
				path={path}
				draft={draft}
				editable={target.kind !== "builtin"}
				dirty={dirty}
				saving={saving}
				nameIssue={issue}
				inspection={inspection}
				inspecting={inspecting}
				scope={
					target.kind === "new"
						? {
								value: scope,
								projectAvailable:
									workspaceId !== undefined && definitions?.projectDir !== undefined,
								onChange: setScope,
							}
						: undefined
				}
				projectUntrusted={projectUntrusted}
				dropped={target.kind === "new" ? target.seed.dropped : undefined}
				notes={target.kind === "new" ? target.seed.problems : undefined}
				failure={failure}
				agentNames={agents
					.filter((entry) => entry.status === "active" && entry.name !== draft.name)
					.map((entry) => entry.name)}
				settingFor={(field) => loweredSettingId(field, ceilingOverride)}
				onChange={(next) => setEdit({ base, draft: next })}
				onSave={() => save()}
				onRevert={() => {
					setEdit(null);
					setFailure(null);
				}}
				onReload={() => {
					setEdit(null);
					setFailure(null);
					setAttempt((value) => value + 1);
				}}
				onOverwrite={() => save(true)}
				onOpenFile={canOpen ? openFile : undefined}
				onDuplicate={() =>
					onDuplicate({
						draft: { ...draft, name: uniqueName(draft.name.trim(), allNames) },
						scope: fileScope,
					})
				}
				onDelete={path ? () => setDeleting(true) : undefined}
				onOpenSetting={(settingId) =>
					useAppStore.getState().openSettings(SettingsSection.Subagents, settingId)
				}
			/>
			{confirmDelete}
		</>
	);
}
