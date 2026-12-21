import {
	isLiveResource,
	type SubagentIsolatedSummary,
	type SubagentResourceSummary,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { createContext, useCallback, useMemo, useState } from "react";
import { selectChatResourceProjection, selectSupportsIsolated, useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import type { IsolatedApplyMode, IsolatedChangesProps, IsolatedPending } from "./resources";

export type IsolatedControls = Omit<IsolatedChangesProps, "variant">;

/** A chat's isolated subagents: their state from the Resources snapshot and what the user can do. */
export interface IsolatedChangesApi {
	summaryOf: (childSessionId: string) => SubagentResourceSummary | undefined;
	controlsFor: (summary: SubagentResourceSummary) => IsolatedControls | undefined;
}

export const IsolatedChangesContext = createContext<IsolatedChangesApi | null>(null);

const NO_SUBAGENTS: readonly SubagentResourceSummary[] = [];

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
	const next = { ...map };
	delete next[key];
	return next;
}

function failure(error: unknown): string {
	return wsErrorCode(error) === "ISOLATED_TARGET_CHANGED"
		? t("resources.isolated.targetChanged")
		: errorText(error);
}

export function useIsolatedChanges(workspaceId: string, sessionId: string): IsolatedChangesApi {
	const supported = useAppStore(selectSupportsIsolated);
	const projection = useAppStore((state) =>
		selectChatResourceProjection(state, { workspaceId, sessionId }),
	);
	const authoritative = projection?.fresh === true;
	const subagents = projection?.snapshot?.subagents ?? NO_SUBAGENTS;
	const older = projection?.older;
	const [pending, setPending] = useState<Record<string, IsolatedPending>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});

	const track = useCallback(
		async <T>(childSessionId: string, kind: IsolatedPending, run: () => Promise<T>) => {
			setPending((current) => ({ ...current, [childSessionId]: kind }));
			setErrors((current) => without(current, childSessionId));
			const outcome = await run().then(
				(value) => ({ value }),
				(error: unknown) => {
					setErrors((current) => ({ ...current, [childSessionId]: failure(error) }));
					return undefined;
				},
			);
			setPending((current) => without(current, childSessionId));
			return outcome?.value;
		},
		[],
	);

	const settle = useCallback(
		(
			connectionGeneration: number,
			childSessionId: string,
			isolated: SubagentIsolatedSummary | undefined,
		) =>
			useAppStore
				.getState()
				.setChatResourceIsolated(
					{ workspaceId, sessionId, connectionGeneration },
					childSessionId,
					isolated,
				),
		[workspaceId, sessionId],
	);

	const apply = useCallback(
		async (childSessionId: string, mode: IsolatedApplyMode) => {
			const generation = useAppStore.getState().connectionGeneration;
			const summary = await track<SubagentIsolatedSummary>(childSessionId, mode, () =>
				getTransport().request("subagent.applyChanges", {
					workspaceId,
					parentSessionId: sessionId,
					childSessionId,
					mode,
				}),
			);
			if (summary) settle(generation, childSessionId, summary);
			return summary;
		},
		[track, settle, workspaceId, sessionId],
	);

	const discard = useCallback(
		async (childSessionId: string) => {
			const generation = useAppStore.getState().connectionGeneration;
			const done = await track(childSessionId, "discard", () =>
				getTransport().request("subagent.discardChanges", {
					workspaceId,
					parentSessionId: sessionId,
					childSessionId,
				}),
			);
			if (done) settle(generation, childSessionId, undefined);
		},
		[track, settle, workspaceId, sessionId],
	);

	const review = useCallback(
		(childSessionId: string, isolated: SubagentIsolatedSummary) => {
			if (!isolated.headTree || !isolated.baseTree) return;
			const store = useAppStore.getState();
			store.setDiffScope(workspaceId, {
				kind: "isolated",
				childSessionId,
				baseTree: isolated.baseTree,
				headTree: isolated.headTree,
			});
			store.revealChanges(workspaceId);
		},
		[workspaceId],
	);

	return useMemo<IsolatedChangesApi>(
		() => ({
			summaryOf: (childSessionId) =>
				subagents.find((summary) => summary.childSessionId === childSessionId) ??
				older?.flatMap((record) =>
					record.kind === "subagent" && record.summary.childSessionId === childSessionId
						? [record.summary]
						: [],
				)[0],
			controlsFor: (summary) => {
				const isolated = summary.isolated;
				if (!supported || !isolated || summary.batch) return undefined;
				const id = summary.childSessionId;
				return {
					summary: isolated,
					live: isLiveResource({ kind: "subagent", summary }),
					authoritative,
					pending: pending[id],
					error: errors[id],
					onReview: () => review(id, isolated),
					onApply: (mode) => apply(id, mode),
					onDiscard: () => discard(id),
				};
			},
		}),
		[subagents, older, supported, authoritative, pending, errors, review, apply, discard],
	);
}
