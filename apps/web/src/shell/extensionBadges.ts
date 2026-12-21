import type { ExtensionQueryParams, Workspace } from "@thinkrail/contracts";
import type { PanelBadgeValue } from "@thinkrail/extension-api/web";
import { type Translator, useT } from "@thinkrail/locales/react";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { extensionPanels, type RegisteredPanel } from "../extensions";
import { type ActionBadge, type ChatAction, tupleKey } from "../lib";
import {
	isChatWorkspace,
	selectContextRepoProject,
	selectWorkspaceById,
	useAppStore,
} from "../store";
import { getTransport } from "../transport";
import { currentOpenableExtensionPanels } from "./extensionPanelHost";

const BADGE_INTERVAL_MS = 60_000;

export interface BadgeTarget {
	readonly panel: RegisteredPanel;
	readonly projectId: string;
}

type BadgeRead = PanelBadgeValue | null;

function badgeKey({ panel, projectId }: BadgeTarget): string {
	return tupleKey("badge", panel.extension, panel.panel, projectId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

export function parseBadgeValue(value: unknown): BadgeRead {
	if (!isRecord(value)) return null;
	const { count } = value;
	return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? { count } : null;
}

export function chatActionId(panel: RegisteredPanel): string {
	return `${panel.extension}.${panel.panel}`;
}

export function badgeProjectOf(workspace: Workspace | null): string | null {
	return workspace && !isChatWorkspace(workspace) ? workspace.projectId : null;
}

export function selectRailBadgeProject(
	state: Parameters<typeof selectContextRepoProject>[0],
): string | null {
	if (state.activeWorkspaceId) {
		return badgeProjectOf(selectWorkspaceById(state, state.activeWorkspaceId));
	}
	return selectContextRepoProject(state)?.id ?? null;
}

export function actionBadge(
	t: Translator,
	panel: RegisteredPanel,
	value: BadgeRead,
): ActionBadge | undefined {
	const badge = panel.declaration.badge;
	if (!badge || !value || value.count === 0) return undefined;
	return { count: value.count, label: t(badge.label, { count: value.count }) };
}

export interface BadgeSchedule {
	readonly ask: () => void;
	readonly reconnect: () => void;
}

export interface ExtensionBadgeDeps {
	readonly request: (params: ExtensionQueryParams) => Promise<unknown>;
	readonly generation: () => number | null;
	readonly openable: () => readonly RegisteredPanel[];
	readonly visible: () => boolean;
	readonly schedule: (handlers: BadgeSchedule) => () => void;
}

export interface ExtensionBadges {
	subscribe(targets: readonly BadgeTarget[], listener: () => void): () => void;
	snapshot(targets: readonly BadgeTarget[]): readonly BadgeRead[];
	refresh(extension: string): void;
}

interface Entry {
	readonly target: BadgeTarget;
	readonly listeners: Set<() => void>;
	value: BadgeRead;
	generation: number | null;
	sequence: number;
	pending: number | null;
}

function sameRead(a: BadgeRead, b: BadgeRead): boolean {
	return a === b || (a !== null && b !== null && a.count === b.count);
}

export function createExtensionBadges(deps: ExtensionBadgeDeps): ExtensionBadges {
	const entries = new Map<string, Entry>();
	const snapshots = new Map<string, readonly BadgeRead[]>();
	let stop: (() => void) | null = null;

	const entryOf = (target: BadgeTarget): Entry => {
		const key = badgeKey(target);
		const known = entries.get(key);
		if (known?.target.panel === target.panel) return known;
		const entry: Entry = {
			target,
			listeners: new Set(),
			value: null,
			generation: null,
			sequence: 0,
			pending: null,
		};
		entries.set(key, entry);
		return entry;
	};
	const read = (entry: Entry | undefined): BadgeRead =>
		entry && entry.generation !== null && entry.generation === deps.generation()
			? entry.value
			: null;
	const notify = (entry: Entry) => {
		for (const listener of [...entry.listeners]) listener();
	};
	const ask = (entry: Entry, force: boolean) => {
		const { panel, projectId } = entry.target;
		const badge = panel.declaration.badge;
		const generation = deps.generation();
		if (!badge || generation === null || !deps.visible()) return;
		if (!deps.openable().includes(panel)) return;
		if (entry.pending === generation && !force) return;
		entry.sequence += 1;
		const sequence = entry.sequence;
		entry.pending = generation;
		const settle = (value: BadgeRead) => {
			if (entry.sequence !== sequence) return;
			entry.pending = null;
			if (deps.generation() !== generation) return;
			const before = read(entry);
			if (before !== null && sameRead(before, value)) return;
			entry.value = value;
			entry.generation = generation;
			if (before !== value) notify(entry);
		};
		deps.request({ extension: panel.extension, method: badge.query, params: { projectId } }).then(
			(answer) => settle(parseBadgeValue(answer)),
			() => settle(null),
		);
	};
	const held = () => [...entries.values()].filter((entry) => entry.listeners.size > 0);
	const askAll = () => {
		for (const entry of held()) ask(entry, false);
	};
	const reconnect = () => {
		for (const entry of entries.values()) notify(entry);
		askAll();
	};
	return {
		subscribe(targets, listener) {
			const subscribed = [...new Map(targets.map((target) => [badgeKey(target), target])).values()]
				.map(entryOf)
				.filter((entry) => !entry.listeners.has(listener));
			for (const entry of subscribed) {
				entry.listeners.add(listener);
				if (entry.listeners.size === 1) ask(entry, false);
			}
			if (!stop && held().length > 0) stop = deps.schedule({ ask: askAll, reconnect });
			return () => {
				for (const entry of subscribed) {
					entry.listeners.delete(listener);
					const { panel } = entry.target;
					if (
						entry.listeners.size ||
						panel.generation === undefined ||
						deps.openable().includes(panel)
					)
						continue;
					// A closed installed generation must not keep its bundle or an old answer alive.
					entry.sequence++;
					const key = badgeKey(entry.target);
					if (entries.get(key) === entry) entries.delete(key);
				}
				if (stop && held().length === 0) {
					stop();
					stop = null;
				}
			};
		},
		snapshot(targets) {
			const key = targets.map(badgeKey).join("\u0000");
			const next = targets.map((target) => {
				const entry = entries.get(badgeKey(target));
				return entry?.target.panel === target.panel ? read(entry) : null;
			});
			const cached = snapshots.get(key);
			if (cached && cached.length === next.length && cached.every((value, i) => value === next[i]))
				return cached;
			snapshots.set(key, next);
			return next;
		},
		refresh(extension) {
			for (const entry of held()) {
				if (entry.target.panel.extension === extension) ask(entry, true);
			}
		},
	};
}

function pageSchedule({ ask, reconnect }: BadgeSchedule): () => void {
	const timer = setInterval(ask, BADGE_INTERVAL_MS);
	window.addEventListener("focus", ask);
	const unsubscribe = useAppStore.subscribe((state, previous) => {
		if (
			state.connectionGeneration !== previous.connectionGeneration ||
			state.status !== previous.status
		) {
			reconnect();
		}
	});
	return () => {
		clearInterval(timer);
		window.removeEventListener("focus", ask);
		unsubscribe();
	};
}

export const extensionBadges = createExtensionBadges({
	request: (params) => getTransport().request("extension.query", params),
	generation: () => {
		const { status, connectionGeneration } = useAppStore.getState();
		return status === "connected" ? connectionGeneration : null;
	},
	openable: currentOpenableExtensionPanels,
	visible: () => document.visibilityState === "visible",
	schedule: pageSchedule,
});

function useBadgeReads(targets: readonly BadgeTarget[]): readonly BadgeRead[] {
	const subscribe = useCallback(
		(listener: () => void) => extensionBadges.subscribe(targets, listener),
		[targets],
	);
	const snapshot = useCallback(() => extensionBadges.snapshot(targets), [targets]);
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function usePanelBadge(
	panel: RegisteredPanel,
	projectId: string | null,
): ActionBadge | undefined {
	const t = useT();
	const targets = useMemo(
		() => (panel.declaration.badge && projectId !== null ? [{ panel, projectId }] : []),
		[panel, projectId],
	);
	const [value = null] = useBadgeReads(targets);
	return actionBadge(t, panel, value);
}

/** `actions` with the badge each one's panel shows for the project of `workspaceId`'s chats. */
export function useBadgedChatActions(
	workspaceId: string,
	actions: readonly ChatAction[],
): readonly ChatAction[] {
	const t = useT();
	const projectId = useAppStore((state) => badgeProjectOf(selectWorkspaceById(state, workspaceId)));
	const targets = useMemo(
		() =>
			projectId === null
				? []
				: extensionPanels()
						.filter(
							(panel) =>
								panel.declaration.badge !== undefined &&
								actions.some((action) => action.id === chatActionId(panel)),
						)
						.map((panel) => ({ panel, projectId })),
		[actions, projectId],
	);
	const reads = useBadgeReads(targets);
	return useMemo(() => {
		const badges = new Map<string, ActionBadge>();
		targets.forEach(({ panel }, index) => {
			const badge = actionBadge(t, panel, reads[index] ?? null);
			if (badge) badges.set(chatActionId(panel), badge);
		});
		if (badges.size === 0) return actions;
		return actions.map((action) => {
			const badge = badges.get(action.id);
			return badge ? { ...action, badge } : action;
		});
	}, [actions, reads, t, targets]);
}
