import {
	type PlanDecisionDetails,
	planDecisionKey,
	SUBAGENT_LAUNCH_TIMEOUT_MS,
	type SubagentCatalogEntry,
	type SubagentPlan,
	type WireModel,
	type WorkspaceArtifactsSnapshot,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
	selectSupportsIsolated,
	selectSupportsPlanDecisions,
	selectWorkspaceById,
	useAppStore,
} from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { projectRelativePath } from "../lib";
import type { AgentMenu } from "./agentInvocation";
import type { PlanCards, PlanDecisionRequest, PlanFile } from "./PlanCard";

const NO_DECISIONS: Record<string, PlanDecisionDetails> = {};
const WORKER = "worker";

function planFiles(
	snapshot: WorkspaceArtifactsSnapshot | undefined,
): Record<string, number | null> {
	if (!snapshot) return {};
	const prefix = `${snapshot.dir}/plans/`;
	const files: Record<string, number | null> = {};
	for (const artifact of snapshot.artifacts)
		if (artifact.path.startsWith(prefix))
			files[artifact.path] = artifact.state === "live" ? artifact.changedAt : null;
	return files;
}

function decisionError(error: unknown): Error {
	const code = wsErrorCode(error);
	if (code === "PLAN_DECIDED") return new Error(t("chat.planCard.alreadyDecided"));
	if (code === "PLAN_NOT_FOUND") return new Error(t("chat.planCard.notFound"));
	return new Error(errorText(error));
}

export function usePlanCards({
	workspaceId,
	sessionId,
	workspaceRoot,
	catalog,
	menu,
	chatModel,
	models,
	onOpenFile,
	bestOf,
}: {
	workspaceId: string;
	sessionId: string;
	workspaceRoot: string | undefined;
	catalog: readonly SubagentCatalogEntry[] | null;
	menu: AgentMenu | null;
	chatModel: WireModel | null;
	models: readonly WireModel[];
	onOpenFile: ((path: string) => void) | undefined;
	bestOf?: PlanCards["bestOf"];
}): PlanCards {
	const supported = useAppStore(selectSupportsPlanDecisions);
	const isolated = useAppStore(
		(s) => selectSupportsIsolated(s) && selectWorkspaceById(s, workspaceId)?.kind !== "chat",
	);
	const decisions = useAppStore((s) => s.sessions[sessionId]?.planDecisions ?? NO_DECISIONS);
	const files = useAppStore(useShallow((s) => planFiles(s.artifactsByWorkspace[workspaceId])));
	const workerEntry =
		menu?.enabled && menu.agents.some((agent) => agent.name === WORKER)
			? catalog?.find((entry) => entry.name === WORKER)
			: undefined;

	const decide = useCallback(
		(request: PlanDecisionRequest) =>
			getTransport()
				.request(
					"subagent.decidePlan",
					{ workspaceId, sessionId, ...request },
					{ timeoutMs: SUBAGENT_LAUNCH_TIMEOUT_MS },
				)
				.then(
					(details) => useAppStore.getState().notePlanDecision(sessionId, details),
					(error: unknown) => {
						throw decisionError(error);
					},
				),
		[workspaceId, sessionId],
	);

	return useMemo<PlanCards>(
		() => ({
			decisionOf: (plan: SubagentPlan) => decisions[planDecisionKey(plan.path, plan.writtenAt)],
			fileOf: (path: string): PlanFile | undefined => {
				const changedAt = files[projectRelativePath(path, workspaceRoot)];
				if (changedAt === undefined) return undefined;
				return changedAt === null ? { changedAt: 0, deleted: true } : { changedAt, deleted: false };
			},
			...(onOpenFile ? { edit: onOpenFile } : {}),
			...(supported ? { decide } : {}),
			...(supported && bestOf ? { bestOf } : {}),
			...(supported && workerEntry
				? {
						worker: {
							turns: workerEntry.maxTurns,
							minutes: workerEntry.maxMinutes,
							chatModel,
							models,
							...(isolated ? { isolated: true } : {}),
						},
					}
				: {}),
		}),
		[
			decisions,
			files,
			workspaceRoot,
			onOpenFile,
			supported,
			decide,
			workerEntry,
			chatModel,
			models,
			isolated,
			bestOf,
		],
	);
}
