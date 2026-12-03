import {
	type DiffStats,
	type EditorInfo,
	PROJECT_ORDER_PROTOCOL_VERSION,
	PROJECT_RENAME_PROTOCOL_VERSION,
	type Project,
	WORKSPACE_RENAME_PROTOCOL_VERSION,
	type Workspace,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import {
	type FocusEvent,
	type KeyboardEvent,
	type RefObject,
	useCallback,
	useEffect,
	useInsertionEffect,
	useRef,
	useState,
} from "react";
import { supportsWorkspaceSettling, toast, useAppStore } from "../store";
import { errorText, getTransport, prewarmWorkspaceSkillLoad } from "../transport";
import { useWorkspaceRead } from "./useWorkspaceRead";

const PREWARM_WORKSPACE_LIMIT = 8;

export function goToProjectHome(projectId: string): void {
	useAppStore.getState().selectProject(projectId, { reveal: true });
	void loadProjectWorkspaces(projectId).catch(() => {});
}

export async function loadProjectWorkspaces(projectId: string): Promise<Workspace[]> {
	const generation = useAppStore.getState().connectionGeneration;
	const rows = await getTransport().request("workspace.list", {
		projectId,
		includeDiffStats: false,
	});
	const store = useAppStore.getState();
	if (store.connectionGeneration !== generation) return rows;
	store.setWorkspaces(projectId, rows);
	if (store.selectedProjectId === projectId) {
		for (const workspace of rows.slice(0, PREWARM_WORKSPACE_LIMIT)) {
			void prewarmWorkspaceSkillLoad(workspace.id).catch(() => {});
		}
	}
	return rows;
}

export function useProjectWorkspaceLists() {
	const generation = useAppStore((state) => state.connectionGeneration);
	const [failures, setFailures] = useState<Record<string, number | undefined>>({});
	const pendingRef = useRef(new Map<string, { generation: number; request: Promise<void> }>());
	const load = useCallback(
		(projectId: string): Promise<void> => {
			const pending = pendingRef.current.get(projectId);
			if (pending?.generation === generation) return pending.request;
			setFailures((previous) => ({ ...previous, [projectId]: undefined }));
			const request = loadProjectWorkspaces(projectId)
				.then(() => {})
				.catch(() => {
					if (useAppStore.getState().connectionGeneration !== generation) return;
					setFailures((previous) => ({ ...previous, [projectId]: generation }));
				})
				.finally(() => {
					if (pendingRef.current.get(projectId)?.request === request)
						pendingRef.current.delete(projectId);
				});
			pendingRef.current.set(projectId, { generation, request });
			return request;
		},
		[generation],
	);
	const failed = useCallback(
		(projectId: string) => failures[projectId] === generation,
		[failures, generation],
	);
	return { failed, load };
}

export function useWorkspaceDiffStats(workspace: Workspace | null): DiffStats | null {
	const generation = useAppStore((state) => state.connectionGeneration);
	const readKey = JSON.stringify([
		generation,
		workspace?.worktreePath,
		workspace?.baseBranch,
		workspace?.diffBase,
	]);
	const [result, setResult] = useState<{
		workspaceId: string;
		readKey: string;
		stats: DiffStats;
	} | null>(null);
	useWorkspaceRead(
		workspace?.id ?? null,
		(id) => getTransport().request("workspace.diffStats", { id }),
		{
			onResult: (stats, workspaceId) => setResult({ workspaceId, readKey, stats }),
			onFailure: () => setResult(null),
		},
		readKey,
	);
	if (!result || !workspace) return null;
	return result.workspaceId === workspace.id && result.readKey === readKey ? result.stats : null;
}

export function canRenameWorkspace(protocolVersion: number | null, workspace: Workspace): boolean {
	return (
		protocolVersion !== null &&
		protocolVersion >= WORKSPACE_RENAME_PROTOCOL_VERSION &&
		workspace.kind !== "default" &&
		workspace.kind !== "external"
	);
}

export function canSettleWorkspace(protocolVersion: number | null, workspace: Workspace): boolean {
	return (
		supportsWorkspaceSettling(protocolVersion) &&
		workspace.kind !== "default" &&
		workspace.kind !== "chat"
	);
}

export function settleWorkspace(workspaceId: string): void {
	void getTransport()
		.request("workspace.settle", { id: workspaceId })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.settleFailed"))));
}

export function unsettleWorkspace(workspaceId: string): void {
	void getTransport()
		.request("workspace.unsettle", { id: workspaceId })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.keepActiveFailed"))));
}

export function markWorkspaceUnread(workspaceId: string): void {
	if (!useAppStore.getState().beginMarkWorkspaceUnread(workspaceId)) return;
	void getTransport()
		.request("workspace.markUnread", { id: workspaceId })
		.then(({ record }) => useAppStore.getState().finishMarkWorkspaceUnread(workspaceId, record))
		.catch((err) => {
			useAppStore.getState().finishMarkWorkspaceUnread(workspaceId, null);
			toast.error(errorText(err, t("panels.workspaceActions.markUnreadFailed")));
		});
}

export function markWorkspaceRead(workspaceId: string): void {
	void getTransport()
		.request("workspace.markRead", { id: workspaceId })
		.then(({ records }) => {
			const store = useAppStore.getState();
			for (const record of records) store.applySessionState(record);
		})
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.markReadFailed"))));
}

export function workspaceRenameValue(currentName: string, input: string): string | null {
	const name = input.trim();
	return name && name !== currentName ? name : null;
}

export interface RenameController<T> {
	start(target: T, currentName: string): void;
	commit(input: string): void;
	cancel(): void;
	reset(): void;
	setCanRename(canRename: boolean): void;
}

export function createRenameController<T>(options: {
	canRename: boolean;
	onRename: (target: T, name: string) => void;
	onEditingChange: (editing: boolean) => void;
}): RenameController<T> {
	let canRename = options.canRename;
	let editing = false;
	let target: T | null = null;
	let startName = "";
	let pending: string | null = null;
	let cancelNext = false;
	const setEditing = (next: boolean) => {
		if (editing === next) return;
		editing = next;
		options.onEditingChange(next);
	};
	const close = () => {
		pending = null;
		cancelNext = false;
		setEditing(false);
	};
	const dispatch = (name: string) => {
		const renamed = target;
		close();
		if (renamed !== null) options.onRename(renamed, name);
	};
	return {
		start(nextTarget, currentName) {
			target = nextTarget;
			startName = currentName;
			pending = null;
			cancelNext = false;
			setEditing(true);
		},
		commit(input) {
			if (!editing) return;
			if (cancelNext) {
				close();
				return;
			}
			const name = workspaceRenameValue(startName, input);
			if (!name) {
				close();
				return;
			}
			if (!canRename) {
				pending = name;
				return;
			}
			dispatch(name);
		},
		cancel() {
			cancelNext = true;
		},
		reset: close,
		setCanRename(next) {
			canRename = next;
			if (canRename && editing && pending) dispatch(pending);
		},
	};
}

export interface InlineRename {
	editing: boolean;
	nameRef: RefObject<HTMLInputElement | null>;
	start(): void;
	inputProps: {
		onBlur: (event: FocusEvent<HTMLInputElement>) => void;
		onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
	};
	onMenuCloseAutoFocus(event: Event): void;
}

type Renameable = { id: string; name: string };

function useRenameController<T>(
	options: Parameters<typeof createRenameController<T>>[0],
): RenameController<T> {
	const [controller] = useState(() => createRenameController(options));
	return controller;
}

export function useInlineRename<T extends Renameable>(options: {
	target: T | null;
	canRename: boolean;
	onRename: (target: T, name: string) => void;
}): InlineRename {
	const { target, canRename, onRename } = options;
	const [editing, setEditing] = useState(false);
	const nameRef = useRef<HTMLInputElement>(null);
	const enterRenameRef = useRef(false);
	const onRenameRef = useRef(onRename);
	useInsertionEffect(() => {
		onRenameRef.current = onRename;
	});
	const controller = useRenameController<T>({
		canRename: false,
		onRename: (renamed, name) => onRenameRef.current(renamed, name),
		onEditingChange: setEditing,
	});

	const targetId = target?.id ?? null;
	useEffect(() => {
		controller.reset();
	}, [controller, targetId]);

	useEffect(() => {
		controller.setCanRename(canRename);
	}, [controller, canRename]);

	useEffect(() => {
		if (!editing) {
			enterRenameRef.current = false;
			return;
		}
		const frame = requestAnimationFrame(() => {
			nameRef.current?.focus();
			nameRef.current?.select();
		});
		return () => cancelAnimationFrame(frame);
	}, [editing]);

	return {
		editing,
		nameRef,
		start() {
			if (!target) return;
			enterRenameRef.current = true;
			controller.start(target, target.name);
		},
		inputProps: {
			onBlur: (event) => controller.commit(event.currentTarget.value),
			onKeyDown: (event) => {
				if (isImeComposing(event.nativeEvent)) return;
				if (event.key === "Enter") {
					event.preventDefault();
					event.currentTarget.blur();
				} else if (event.key === "Escape") {
					event.preventDefault();
					controller.cancel();
					event.currentTarget.blur();
				}
			},
		},
		onMenuCloseAutoFocus(event) {
			if (!enterRenameRef.current) return;
			enterRenameRef.current = false;
			event.preventDefault();
		},
	};
}

export function useEditors(): EditorInfo[] {
	const [editors, setEditors] = useState<EditorInfo[]>([]);
	useEffect(() => {
		let cancelled = false;
		void getTransport()
			.request("editor.list", {})
			.then((list) => {
				if (!cancelled) setEditors(list);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);
	return editors;
}

export function removeWorkspace(workspaceId: string): void {
	void getTransport()
		.request("workspace.remove", { id: workspaceId })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.removeFailed"))));
}

export function openWorkspaceIn(workspace: Workspace, editor: EditorInfo): void {
	if (editor.kind === "terminal") {
		useAppStore.getState().activateWorkspace(workspace);
		useAppStore.getState().addTerminal(workspace.id, `${editor.id} .`);
		return;
	}
	void getTransport()
		.request("workspace.openIn", { id: workspace.id, editor: editor.id })
		.catch((err) =>
			toast.error(
				errorText(err, t("panels.workspaceActions.openInFailed", { editor: editor.label })),
			),
		);
}

export function revealWorkspace(workspace: Workspace): void {
	void getTransport()
		.request("workspace.reveal", { id: workspace.id })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.revealFailed"))));
}

export function canRenameProject(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= PROJECT_RENAME_PROTOCOL_VERSION;
}

export function renameProject(project: Project, name: string): void {
	void getTransport()
		.request("project.rename", { id: project.id, name })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.renameProjectFailed"))));
}

export function canMoveProject(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= PROJECT_ORDER_PROTOCOL_VERSION;
}

export async function moveProject(
	id: string,
	targetId: string,
	placement: "before" | "after",
): Promise<boolean> {
	try {
		await getTransport().request("project.move", { id, targetId, placement });
		return true;
	} catch (err) {
		toast.error(errorText(err, t("panels.workspaceActions.moveProjectFailed")));
		return false;
	}
}

export function renameWorkspace(workspace: Workspace, name: string): void {
	void getTransport()
		.request("workspace.rename", { id: workspace.id, name })
		.catch((err) =>
			toast.error(errorText(err, t("panels.workspaceActions.renameWorkspaceFailed"))),
		);
}
