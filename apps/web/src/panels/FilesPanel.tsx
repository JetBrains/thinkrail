import { RiCollapseVerticalLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { ToggleSegment } from "@thinkrail/ui/toggle-segment";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	isChatWorkspace,
	selectActiveFilePath,
	selectFilesTreeView,
	selectWorkspaceById,
	useAppStore,
} from "../store";
import { ChangesPanel } from "./ChangesPanel";
import {
	buildChangeMarks,
	buildChangesTree,
	type ChangeMarks,
	changeTreeFolderPaths,
} from "./changesModel";
import { FileTree, type RevealTarget } from "./FileTree";
import { HeaderIconButton } from "./HeaderIconButton";
import { RememberedScrollArea } from "./RememberedScrollArea";
import { useGitStatus } from "./useGitStatus";

export function FilesPanel({ workspaceId }: { workspaceId: string }) {
	const t = useT();
	const chat = useAppStore((s) => {
		const workspace = selectWorkspaceById(s, workspaceId);
		return workspace !== null && isChatWorkspace(workspace);
	});
	const mode = useAppStore((s) => (chat ? "all" : s.filesMode));
	const setMode = useAppStore((s) => s.setFilesMode);
	const changesView = useAppStore((s) => s.changesView);
	const { status, error, reload } = useGitStatus(chat ? null : workspaceId);
	const marks = useMemo(() => buildChangeMarks(status?.changes ?? []), [status]);
	const count = status?.changes.length ?? 0;
	const canCollapse = mode === "all" || (changesView === "tree" && count > 0);
	const collapseAll = () => {
		const store = useAppStore.getState();
		if (mode === "all") store.collapseAllFiles(workspaceId);
		else if (status) {
			store.setChangedTreeCollapsed(
				workspaceId,
				changeTreeFolderPaths(buildChangesTree(status.changes)),
				true,
			);
		}
	};

	return (
		<div data-files-mode={mode} className="flex h-full min-h-0 flex-col">
			<Toolbar
				data-testid="files-mode-toggle"
				aria-label={t("panels.files.toolbar")}
				className="flex h-panel-header-row shrink-0 items-center gap-4 overflow-clip border-border-default border-b px-12"
			>
				<ToggleSegment
					testid="files-mode-all"
					label={t("panels.files.all")}
					active={mode === "all"}
					onClick={() => setMode("all")}
				/>
				{chat ? null : (
					<ToggleSegment
						testid="files-mode-changed"
						label={
							count > 0 ? t("panels.files.changedCount", { count }) : t("panels.files.changed")
						}
						active={mode === "changed"}
						onClick={() => setMode("changed")}
					/>
				)}
				{canCollapse ? (
					<div className="ml-auto flex shrink-0">
						<HeaderIconButton
							testid="files-collapse-all"
							label={t("panels.files.collapseAll")}
							onClick={collapseAll}
							icon={RiCollapseVerticalLine}
						/>
					</div>
				) : null}
			</Toolbar>
			{mode === "all" ? (
				<AllFiles workspaceId={workspaceId} marks={marks} />
			) : (
				<div data-focus-default className="min-h-0 flex-1">
					<ChangesPanel workspaceId={workspaceId} status={status} error={error} reload={reload} />
				</div>
			)}
		</div>
	);
}

function AllFiles({ workspaceId, marks }: { workspaceId: string; marks: ChangeMarks }) {
	const activePath = useAppStore((s) => selectActiveFilePath(s, workspaceId));
	const [revealOnMount] = useState(
		() =>
			activePath !== null &&
			activePath !== selectFilesTreeView(useAppStore.getState(), workspaceId).seenActivePath,
	);
	const folderReveal = useAppStore((s) =>
		s.filesRevealRequest?.workspaceId === workspaceId ? s.filesRevealRequest : null,
	);
	const [restoreScroll] = useState(() => !revealOnMount && folderReveal === null);
	const [revealTarget, setRevealTarget] = useState<RevealTarget | null>(null);
	const previousActive = useRef<string | null | undefined>(revealOnMount ? undefined : activePath);

	useEffect(() => {
		const before = previousActive.current;
		previousActive.current = activePath;
		if (activePath === null || activePath === before) return;
		useAppStore.getState().revealInFiles(workspaceId, activePath);
		setRevealTarget({ path: activePath });
	}, [activePath, workspaceId]);

	useEffect(() => {
		if (!folderReveal) return;
		setRevealTarget({ path: folderReveal.path });
		useAppStore.getState().clearFilesRevealRequest();
	}, [folderReveal]);

	return (
		<div data-focus-default className="contents">
			<RememberedScrollArea
				workspaceId={workspaceId}
				view="all"
				restore={restoreScroll}
				className="min-h-0 flex-1"
				viewportClassName="p-panel-inset"
			>
				<FileTree
					workspaceId={workspaceId}
					marks={marks}
					activePath={activePath}
					revealTarget={revealTarget}
					onRevealed={() => setRevealTarget(null)}
				/>
			</RememberedScrollArea>
		</div>
	);
}
