import { useEffect } from "react";
import {
	selectSkillAvailable,
	selectSkillScopePending,
	supportsSkillAvailability,
	useAppStore,
} from "../store";
import { getTransport } from "./wireTransport";

const inFlight = new Map<string, Promise<void>>();

export function ensureSkillNames(
	scope: string | null,
	options: { refresh?: boolean } = {},
): Promise<void> {
	const key = scope ?? "";
	const state = useAppStore.getState();
	const wanted = options.refresh
		? supportsSkillAvailability(state.protocolVersion)
		: selectSkillScopePending(state, scope);
	if (!wanted) {
		return Promise.resolve();
	}
	const pending = inFlight.get(key);
	if (pending) return pending;
	const revision = state.skillNamesRevision;
	const request = getTransport()
		.request("skill.list", scope ? { projectId: scope } : {})
		.then(
			(commands) => {
				useAppStore.getState().installSkillNames(
					key,
					commands.map((command) => command.name),
					revision,
				);
			},
			() => {
				const current = useAppStore.getState();
				if (current.skillNamesByScope[key] === undefined) {
					current.installSkillNames(key, [], revision);
				}
			},
		)
		.finally(() => {
			inFlight.delete(key);
		})
		.then(() =>
			useAppStore.getState().skillNamesRevision === revision ? undefined : ensureSkillNames(scope),
		);
	inFlight.set(key, request);
	return request;
}

export function useSkillAvailable(name: string, projectId?: string | null): boolean {
	const available = useAppStore((state) => selectSkillAvailable(state, name, projectId));
	const pending = useAppStore((state) => selectSkillScopePending(state, projectId));
	useEffect(() => {
		void ensureSkillNames(projectId ?? null, { refresh: true });
	}, [projectId]);
	useEffect(() => {
		if (pending) void ensureSkillNames(projectId ?? null);
	}, [pending, projectId]);
	return available;
}
