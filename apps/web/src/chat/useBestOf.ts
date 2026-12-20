import type { SubagentCatalogEntry, SubagentPlan, WireModel } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { useCallback, useMemo, useState } from "react";
import {
	selectSupportsSubagentBatches,
	selectWorkspaceById,
	selectWorkspaceCheckCommands,
	useAppStore,
} from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import type { AgentMenu } from "./agentInvocation";
import type { BestOfDialogProps, BestOfModel, BestOfSource, BestOfStart } from "./batch";
import { openResourceTab } from "./resourceTabs";

const WORKER = "worker";

export interface BestOfPlan {
	childSessionId: string;
	plan: SubagentPlan;
}

function modelOf(model: WireModel): BestOfModel {
	return { ref: `${model.provider}/${model.id}`, name: model.name };
}

function pinnedModel(pin: string, models: readonly WireModel[]): BestOfModel {
	const known = models.find((model) => `${model.provider}/${model.id}` === pin || model.id === pin);
	return { ref: pin, name: known?.name ?? pin };
}

function startError(error: unknown): Error {
	const code = wsErrorCode(error);
	if (code === "PLAN_DECIDED") return new Error(t("chat.planCard.alreadyDecided"));
	if (code === "PLAN_NOT_FOUND") return new Error(t("chat.planCard.notFound"));
	return new Error(errorText(error));
}

export function useBestOf({
	workspaceId,
	sessionId,
	catalog,
	menu,
	chatModel,
	models,
}: {
	workspaceId: string;
	sessionId: string;
	catalog: readonly SubagentCatalogEntry[] | null;
	menu: AgentMenu | null;
	chatModel: WireModel | null;
	models: readonly WireModel[];
}): {
	open: ((source: BestOfSource, plan?: BestOfPlan) => void) | undefined;
	dialog: BestOfDialogProps | null;
} {
	const supported = useAppStore(
		(s) => selectSupportsSubagentBatches(s) && selectWorkspaceById(s, workspaceId)?.kind !== "chat",
	);
	const checks = useAppStore((s) => selectWorkspaceCheckCommands(s, workspaceId));
	const [request, setRequest] = useState<{ source: BestOfSource; plan?: BestOfPlan } | null>(null);
	const agents = useMemo(
		() =>
			(catalog ?? [])
				.filter(
					(entry) =>
						(entry.access === "edit" || entry.access === "isolated") &&
						menu?.agents.some((choice) => choice.name === entry.name),
				)
				.map((entry) => ({
					name: entry.name,
					maxTurns: entry.maxTurns,
					...(entry.model ? { model: pinnedModel(entry.model, models) } : {}),
				})),
		[catalog, menu, models],
	);
	const available = supported && menu?.enabled === true && agents.length > 0;
	const open = useCallback(
		(source: BestOfSource, plan?: BestOfPlan) => setRequest(plan ? { source, plan } : { source }),
		[],
	);
	const close = useCallback(() => setRequest(null), []);
	const plan = request?.plan;

	const start = useCallback(
		async (start: BestOfStart) => {
			const batch = await getTransport()
				.request("subagentBatch.startBestOf", {
					workspaceId,
					sessionId,
					agent: start.agent,
					...(plan
						? { plan: { childSessionId: plan.childSessionId, planPath: plan.plan.path } }
						: start.task !== undefined
							? { task: start.task }
							: {}),
					candidates: start.candidates,
					checks: start.checks,
				})
				.catch((error: unknown) => {
					throw startError(error);
				});
			if (plan)
				useAppStore.getState().notePlanDecision(sessionId, {
					childSessionId: plan.childSessionId,
					planPath: plan.plan.path,
					writtenAt: plan.plan.writtenAt,
					decision: "best-of",
					batchId: batch.id,
				});
			setRequest(null);
			openResourceTab(
				workspaceId,
				{
					sessionId,
					resource: "batch",
					resourceId: batch.id,
					name: t("chat.batch.title", { count: batch.members.length }),
				},
				"keep",
			);
		},
		[workspaceId, sessionId, plan],
	);

	const dialog = useMemo<BestOfDialogProps | null>(
		() =>
			request
				? {
						source: request.source,
						agents,
						defaultAgent: WORKER,
						chatModel: chatModel ? modelOf(chatModel) : null,
						models: models.map(modelOf),
						checks,
						onStart: start,
						onClose: close,
					}
				: null,
		[request, agents, chatModel, models, checks, start, close],
	);

	return { open: available ? open : undefined, dialog };
}
