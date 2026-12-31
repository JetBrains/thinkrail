import type { Workspace } from "@thinkrail/contracts";
import { T, useT } from "@thinkrail/locales/react";
import { useEffect, useState } from "react";
import { getTransport } from "@/transport";
import { isExternalWorkspace, selectSupportsIsolated, useAppStore, workspaceName } from "../store";
import { ConfirmDialog } from "./ConfirmDialog";
import { removeWorkspace } from "./workspaceActions";

export function RemoveWorkspaceDialog({
	workspace,
	open,
	onOpenChange,
}: {
	workspace: Workspace;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const t = useT();
	const isExternal = isExternalWorkspace(workspace);
	const artifactCount = useAppStore(
		(s) => s.artifactsByWorkspace[workspace.id]?.artifacts.length ?? 0,
	);
	const isolatedSupported = useAppStore(selectSupportsIsolated);
	const [isolated, setIsolated] = useState(0);
	useEffect(() => {
		setIsolated(0);
		if (!open || !isolatedSupported) return;
		let current = true;
		void getTransport()
			.request("workspace.removalCheck", { ids: [workspace.id] })
			.then(([check]) => {
				if (current) setIsolated(check?.isolatedUnapplied ?? 0);
			})
			.catch(() => {});
		return () => {
			current = false;
		};
	}, [open, isolatedSupported, workspace.id]);
	const branch = <span key="branch" className="tr-text-emphasis text-text-default" />;
	return (
		<ConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			title={
				isExternal
					? t("panels.removeWorkspace.titleExternal", { name: workspaceName(t, workspace) })
					: t("panels.removeWorkspace.title", { name: workspaceName(t, workspace) })
			}
			description={
				<>
					<T
						i18nKey={
							isExternal
								? "panels.removeWorkspace.descriptionExternal"
								: "panels.removeWorkspace.description"
						}
						values={{ branch: workspace.branch }}
						components={[branch]}
					/>
					{!isExternal && artifactCount > 0 ? (
						<span data-testid="remove-workspace-artifacts" className="mt-4 block">
							{t("panels.removeWorkspace.artifacts", { count: artifactCount })}
						</span>
					) : null}
					{isolated > 0 ? (
						<span data-testid="remove-workspace-isolated" className="mt-4 block">
							{t("panels.removeWorkspace.isolated", { count: isolated })}
						</span>
					) : null}
				</>
			}
			confirmLabel={isExternal ? t("panels.removeWorkspace.confirmExternal") : t("common.remove")}
			destructive
			confirmTestId="confirm-remove"
			onConfirm={() => removeWorkspace(workspace.id)}
		/>
	);
}
