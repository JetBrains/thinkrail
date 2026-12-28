import {
	type EditorInfo,
	PROJECT_ORDER_PROTOCOL_VERSION,
	PROJECT_RENAME_PROTOCOL_VERSION,
	type Project,
	SETTLED_REMOVAL_TIMEOUT_MS,
	WORKSPACE_RENAME_PROTOCOL_VERSION,
	type Workspace,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import {
	type FocusEvent,
	type KeyboardEvent,
	type RefObject,
	useEffect,
	useInsertionEffect,
	useRef,
	useState,
} from "react";
import {
	selectAllows,
	selectWorkspaceSettleObservations,
	supportsWorkspaceSettling,
	toast,
	useAppStore,
} from "../store";
import {
	errorText,
	getTransport,
	prewarmWorkspaceSkillLoad,
	RequestTimeoutError,
} from "../transport";

const PREWARM_WORKSPACE_LIMIT = 8;

export function goToProjectHome(projectId: string): void {
	useAppStore.getState().selectProject(projectId, { reveal: true });
	void loadProjectWorkspaces(projectId).catch(() => {});
}

export async function loadProjectWorkspaces(projectId: string): Promise<Workspace[]> {
	const rows = await getTransport().request("workspace.list", {
		projectId,
		includeDiffStats: false,
	});
	const store = useAppStore.getState();
	store.setWorkspaces(projectId, rows, { withoutStats: true });
	void getTransport()
		.request("workspace.list", { projectId })
		.then((withStats) => useAppStore.getState().mergeWorkspaceDiffStats(projectId, withStats))
		.catch(() => {});
	if (store.selectedProjectId === projectId) {
		for (const workspace of rows.slice(0, PREWARM_WORKSPACE_LIMIT)) {
			void prewarmWorkspaceSkillLoad(workspace.id).catch(() => {});
		}
	}
	return rows;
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
	const state = useAppStore.getState();
	const params = state.workspaceSettleAttentionSupported
		? { id: workspaceId, ...selectWorkspaceSettleObservations(state, workspaceId) }
		: { id: workspaceId };
	void getTransport()
		.request("workspace.settle", params)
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

const NO_EDITORS: EditorInfo[] = [];

/** The host's editors to open a workspace in, when this connection may list them and open one. */
export function useEditors(): EditorInfo[] {
	const opens = useAppStore(
		(s) =>
			s.protocolVersion !== null &&
			selectAllows(s, "editor.list") &&
			selectAllows(s, "workspace.openIn"),
	);
	const [editors, setEditors] = useState<EditorInfo[]>(NO_EDITORS);
	useEffect(() => {
		if (!opens) return;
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
	}, [opens]);
	return opens ? editors : NO_EDITORS;
}

export function removeWorkspace(workspaceId: string): void {
	void getTransport()
		.request("workspace.remove", { id: workspaceId })
		.catch((err) => toast.error(errorText(err, t("panels.workspaceActions.removeFailed"))));
}

/** One guarded request per row, so a long list never outlives a request timeout; the host rechecks each. */
export async function removeSettledWorkspaces(
	workspaces: readonly Pick<Workspace, "id" | "lastActiveAt">[],
): Promise<{ removed: number; kept: number; unconfirmed: number }> {
	const counts = { removed: 0, kept: 0, unconfirmed: 0 };
	for (const workspace of workspaces) {
		const outcome = await getTransport()
			.request(
				"workspace.removeSettled",
				{
					id: workspace.id,
					...(workspace.lastActiveAt === undefined ? {} : { lastActiveAt: workspace.lastActiveAt }),
				},
				{ timeoutMs: SETTLED_REMOVAL_TIMEOUT_MS },
			)
			.then(
				(result) => (result.removed ? "removed" : "kept"),
				(err: unknown) => (err instanceof RequestTimeoutError ? "unconfirmed" : "kept"),
			);
		counts[outcome] += 1;
	}
	if (counts.removed > 0) {
		toast.success(t("panels.settledRemoval.removed", { count: counts.removed }));
	}
	if (counts.kept > 0) toast.warning(t("panels.settledRemoval.kept", { count: counts.kept }));
	if (counts.unconfirmed > 0) {
		toast.info(t("panels.settledRemoval.unconfirmed", { count: counts.unconfirmed }));
	}
	return counts;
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
