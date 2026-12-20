import { type SubagentBatch, WS_CHANNELS } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { useCallback, useEffect, useState } from "react";
import { selectSupportsSubagentBatches, useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import type { BatchAction, PartsApplyOptions } from "./batch";
import { openResourceTab } from "./resourceTabs";

function failure(error: unknown): string {
	const code = wsErrorCode(error);
	if (code === "BATCH_NOT_FOUND") return t("chat.batch.notFound");
	if (code === "ISOLATED_TARGET_CHANGED") return t("resources.isolated.targetChanged");
	return errorText(error);
}

export function useSubagentBatch(workspaceId: string, sessionId: string, batchId: string) {
	const supported = useAppStore(selectSupportsSubagentBatches);
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const [batch, setBatch] = useState<SubagentBatch | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [pending, setPending] = useState<BatchAction | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!supported || connectionGeneration === 0) return;
		let active = true;
		const transport = getTransport();
		const unsubscribe = transport.subscribe(WS_CHANNELS.subagentBatchChanged, (payload) => {
			const next = payload as SubagentBatch;
			if (active && next.id === batchId) setBatch(next);
		});
		transport.request("subagentBatch.get", { workspaceId, sessionId, batchId }).then(
			(read) => {
				if (!active) return;
				setBatch(read);
				setLoadError(null);
			},
			(reason: unknown) => {
				if (active) setLoadError(failure(reason));
			},
		);
		return () => {
			active = false;
			unsubscribe();
		};
	}, [supported, connectionGeneration, workspaceId, sessionId, batchId]);

	const run = useCallback(async (action: BatchAction, request: () => Promise<SubagentBatch>) => {
		setPending(action);
		setError(null);
		const next = await request().then(
			(value) => value,
			(reason: unknown) => {
				setError(failure(reason));
				return undefined;
			},
		);
		if (next) setBatch(next);
		setPending(null);
		return next;
	}, []);

	const ids = { workspaceId, sessionId, batchId };
	const transport = () => getTransport();
	const memberOf = (label: string) => batch?.members.find((member) => member.label === label);

	return {
		batch,
		loadError,
		pending,
		error,
		reveal: () => void run("reveal", () => transport().request("subagentBatch.reveal", ids)),
		stop: () => void run("stop", () => transport().request("subagentBatch.stop", ids)),
		discard: () => void run("discard", () => transport().request("subagentBatch.discard", ids)),
		apply: (label: string, mode: "apply" | "markers") =>
			run(mode, () => transport().request("subagentBatch.apply", { ...ids, label, mode })),
		applyParts: (labels: string[] | "all", options: PartsApplyOptions) =>
			run(options.mode, () =>
				transport().request("subagentBatch.apply", { ...ids, labels, ...options }),
			),
		runChecks: (label?: string) =>
			void run("checks", () =>
				transport().request("subagentBatch.runChecks", {
					...ids,
					...(label !== undefined ? { label } : {}),
				}),
			),
		reviewNotes: () =>
			void run("notes", () => transport().request("subagentBatch.reviewNotes", ids)),
		review: (label: string) => {
			const member = memberOf(label);
			const isolated = member?.isolated;
			if (!member?.childSessionId || !isolated?.baseTree || !isolated.headTree) return;
			const store = useAppStore.getState();
			store.setDiffScope(workspaceId, {
				kind: "isolated",
				childSessionId: member.childSessionId,
				baseTree: isolated.baseTree,
				headTree: isolated.headTree,
				...(batch?.kind === "parallel" ? {} : { candidate: { label } }),
			});
			store.revealChanges(workspaceId);
		},
		compare: (from: string, to: string) => {
			const base = memberOf(from)?.isolated?.headTree;
			const target = memberOf(to);
			if (!base || !target?.childSessionId || !target.isolated?.headTree) return;
			const store = useAppStore.getState();
			store.setDiffScope(workspaceId, {
				kind: "isolated",
				childSessionId: target.childSessionId,
				baseTree: base,
				headTree: target.isolated.headTree,
				candidate: { label: to, against: from },
			});
			store.revealChanges(workspaceId);
		},
		openTranscript: (label: string) => {
			const childSessionId = memberOf(label)?.childSessionId;
			if (!childSessionId) return;
			openResourceTab(
				workspaceId,
				{
					sessionId,
					resource: "subagent",
					resourceId: childSessionId,
					name:
						batch?.kind === "parallel"
							? t("chat.parallel.partName", { label })
							: t("chat.batch.candidateName", { label }),
				},
				"preview",
			);
		},
	};
}
