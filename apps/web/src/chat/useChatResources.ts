import {
	type BackgroundCommandOutputResult,
	RESOURCE_HISTORY_MAX_PAGE_LIMIT,
	type ResourceHistoryCursor,
	type ResourceHistoryPage,
	type ResourceKind,
	type ResourceRecord,
	resourceHistoryCursor,
	resourceRecordId,
	type SessionResources,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tupleKey } from "@/lib";
import {
	type ChatResourceScope,
	isActiveBackgroundCommand,
	isActiveSubagent,
	isChatResourceConnectionCurrent,
	isChatResourceReadCurrent,
	isChatResourceScopeAlive,
	selectChatResourceAuthority,
	selectChatResourceGroups,
	selectChatResourceIsolatedRefresh,
	selectChatResourceOldest,
	selectChatResourceProjection,
	selectChatResourcesLoading,
	selectChatResourcesStaleness,
	selectChatResourcesVisible,
	selectSupportsMcp,
	supportsChatResources,
	supportsResourceHistory,
	supportsSubagentBatches,
	useAppStore,
} from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import {
	type DetailPollScheduler,
	defaultDetailScheduler,
	detailRetryDelay,
	startDetailPolling,
} from "./detailPolling";

type ResourceStore = ReturnType<typeof useAppStore.getState>;
type ResourceRead = Parameters<ResourceStore["installChatResources"]>[0];

const FOREIGN_SNAPSHOT = "Resource snapshot belongs to another chat.";

function historyPageRecords(page: ResourceHistoryPage): ResourceRecord[] {
	return page.kind === "command"
		? page.items.map((summary) => ({ kind: "command", summary }))
		: [
				...page.items.map((summary): ResourceRecord => ({ kind: "subagent", summary })),
				...(page.commands ?? []).map((summary): ResourceRecord => ({ kind: "command", summary })),
			];
}

export function startChatResourceSync(
	scope: ChatResourceScope,
	deps: {
		state: () => ResourceStore;
		read: () => Promise<SessionResources>;
		readHistory?: (
			kind: ResourceKind,
			before: ResourceHistoryCursor,
			limit: number,
		) => Promise<ResourceHistoryPage>;
		subscribe: (invalidate: (scope: ChatResourceScope) => void) => () => void;
		scheduler?: DetailPollScheduler;
	},
) {
	const scheduler = deps.scheduler ?? defaultDetailScheduler;
	const generation = deps.state().connectionGeneration;
	let active = true;
	let inFlight = false;
	let failures = 0;
	let retryTimer: unknown;
	const current = () =>
		active &&
		isChatResourceConnectionCurrent(deps.state(), { ...scope, connectionGeneration: generation });
	const cancelRetry = () => {
		if (retryTimer !== undefined) scheduler.clear(retryTimer);
		retryTimer = undefined;
	};
	const refreshIsolated = async (read: ResourceRead) => {
		const readHistory = deps.readHistory;
		if (!readHistory) return;
		const refreshed = new Set<string>();
		for (;;) {
			if (!current() || !isChatResourceReadCurrent(deps.state(), read)) return;
			const next = selectChatResourceIsolatedRefresh(deps.state(), scope, refreshed);
			if (!next) return;
			const page = await readHistory(
				"subagent",
				resourceHistoryCursor(next.before),
				Math.min(next.runs, RESOURCE_HISTORY_MAX_PAGE_LIMIT),
			);
			if (page.kind !== "subagent" || !current()) return;
			const known = refreshed.size;
			for (const item of page.items) refreshed.add(item.childSessionId);
			deps.state().refreshChatResourceHistory(read, historyPageRecords(page));
			if (refreshed.size === known || !page.hasMore) return;
		}
	};
	const run = async () => {
		if (inFlight || !current()) return;
		cancelRetry();
		const projection = selectChatResourceProjection(deps.state(), scope);
		if (!projection) return;
		const read = { ...scope, connectionGeneration: generation, revision: projection.revision };
		inFlight = true;
		try {
			const snapshot = await deps.read();
			if (snapshot.workspaceId !== scope.workspaceId || snapshot.sessionId !== scope.sessionId) {
				if (current()) deps.state().failChatResources(read, FOREIGN_SNAPSHOT, false);
				return;
			}
			if (current()) deps.state().installChatResources(read, snapshot);
			await refreshIsolated(read);
			failures = 0;
		} catch (error) {
			if (current()) {
				const permanent = wsErrorCode(error) === "RESOURCE_UNAVAILABLE";
				deps.state().failChatResources(read, errorText(error), !permanent);
				if (permanent) return;
				failures++;
				retryTimer = scheduler.set(() => {
					retryTimer = undefined;
					void run();
				}, detailRetryDelay(failures));
			}
		} finally {
			inFlight = false;
			const latest = selectChatResourceProjection(deps.state(), scope);
			if (current() && latest && latest.revision !== read.revision) void run();
		}
	};
	const refresh = () => {
		if (!current()) return;
		failures = 0;
		cancelRetry();
		deps.state().invalidateChatResources(scope);
		void run();
	};
	const unsubscribe = deps.subscribe((changed) => {
		if (changed.workspaceId === scope.workspaceId && changed.sessionId === scope.sessionId)
			refresh();
	});
	refresh();
	return {
		refresh,
		dispose: () => {
			active = false;
			cancelRetry();
			unsubscribe();
		},
	};
}

type ChatResourceSync = ReturnType<typeof startChatResourceSync>;

export function createChatResourceSyncs() {
	const entries = new Map<string, { sync: ChatResourceSync; consumers: number }>();
	return (scope: ChatResourceScope, deps: Parameters<typeof startChatResourceSync>[1]) => {
		const state = deps.state();
		const key = tupleKey(
			"chat-resources",
			scope.workspaceId,
			scope.sessionId,
			String(state.connectionGeneration),
			String(state.welcomeGeneration),
			String(state.protocolVersion),
		);
		let entry = entries.get(key);
		if (!entry) {
			entry = { sync: startChatResourceSync(scope, deps), consumers: 0 };
			entries.set(key, entry);
		}
		entry.consumers++;
		const held = entry;
		let released = false;
		return {
			refresh: () => held.sync.refresh(),
			release: () => {
				if (released) return;
				released = true;
				if (--held.consumers > 0) return;
				entries.delete(key);
				held.sync.dispose();
			},
		};
	};
}

const acquireChatResourceSync = createChatResourceSyncs();

export type ResourceActionState = Record<string, { pending: boolean; error: string | null }>;

export function isChatResourcesKnownUnsupported(protocolVersion: number | null): boolean {
	return protocolVersion !== null && !supportsChatResources(protocolVersion);
}

const EMPTY_RESOURCE_ACTIONS: ResourceActionState = {};

export function createChatResourceControls(
	scope: ChatResourceScope,
	deps: {
		state: () => ResourceStore;
		stopCommand: (id: string) => Promise<unknown>;
		stopSubagent: (id: string) => Promise<unknown>;
		stopBatch?: (batchId: string) => Promise<unknown>;
		stopAll: () => Promise<unknown>;
		setMcpEnabled: (name: string, enabled: boolean) => Promise<unknown>;
		reconnectMcp: (name: string) => Promise<unknown>;
		readHistory?: (
			kind: ResourceKind,
			before: ResourceHistoryCursor,
		) => Promise<ResourceHistoryPage>;
		onChange: (actions: ResourceActionState) => void;
	},
) {
	const generation = deps.state().connectionGeneration;
	let active = true;
	let actions: ResourceActionState = {};
	const current = () =>
		active &&
		isChatResourceConnectionCurrent(deps.state(), { ...scope, connectionGeneration: generation });
	const mcpServer = (name: string) =>
		selectChatResourceProjection(deps.state(), scope)?.snapshot?.mcpServers?.find(
			(server) => server.name === name,
		);
	const run = async (key: string, request: () => Promise<unknown>) => {
		if (!current() || !selectChatResourceAuthority(deps.state(), scope) || actions[key]?.pending)
			return;
		actions = { ...actions, [key]: { pending: true, error: null } };
		deps.onChange(actions);
		let error: string | null = null;
		try {
			await request();
		} catch (failure) {
			error = errorText(failure);
		}
		if (!current()) return;
		actions = { ...actions, [key]: { pending: false, error } };
		deps.onChange(actions);
	};
	return {
		stopCommand: (id: string) => {
			const command = selectChatResourceProjection(deps.state(), scope)?.snapshot?.commands.find(
				(item) => item.id === id,
			);
			if (command && isActiveBackgroundCommand(command))
				void run(`command:${id}`, () => deps.stopCommand(id));
		},
		stopSubagent: (id: string) => {
			const child = selectChatResourceProjection(deps.state(), scope)?.snapshot?.subagents.find(
				(item) => item.childSessionId === id,
			);
			if (child && isActiveSubagent(child) && !actions.all?.pending)
				void run(`subagent:${id}`, () => deps.stopSubagent(id));
		},
		stopBatch: (batchId: string) => {
			const stopBatch = deps.stopBatch;
			const live = selectChatResourceProjection(deps.state(), scope)?.snapshot?.subagents.some(
				(item) => item.batch?.id === batchId && isActiveSubagent(item),
			);
			if (stopBatch && live && !actions.all?.pending)
				void run(`batch:${batchId}`, () => stopBatch(batchId));
		},
		stopAll: () => {
			if (
				Object.entries(actions).some(([key, value]) => key.startsWith("subagent:") && value.pending)
			)
				return;
			void run("all", deps.stopAll);
		},
		setMcpEnabled: (name: string, enabled: boolean) => {
			if (mcpServer(name)) void run(`mcp:${name}`, () => deps.setMcpEnabled(name, enabled));
		},
		reconnectMcp: (name: string) => {
			if (mcpServer(name)) void run(`mcp:${name}`, () => deps.reconnectMcp(name));
		},
		loadOlder: (kind: ResourceKind) => {
			const readHistory = deps.readHistory;
			const oldest = selectChatResourceOldest(deps.state(), scope, kind);
			if (!readHistory || !oldest) return;
			void run(`history:${kind}`, async () => {
				const page = await readHistory(kind, resourceHistoryCursor(oldest));
				if (page.kind !== kind) throw new Error("Resource history page belongs to another kind.");
				const records = historyPageRecords(page);
				if (current())
					deps
						.state()
						.appendChatResourceHistory(
							{ ...scope, connectionGeneration: generation },
							kind,
							resourceRecordId(oldest),
							records,
						);
			});
		},
		dispose: () => {
			active = false;
		},
	};
}

export function useChatResources(workspaceId: string, sessionId: string) {
	const scope = useMemo(() => ({ workspaceId, sessionId }), [workspaceId, sessionId]);
	const projection = useAppStore((state) => selectChatResourceProjection(state, scope));
	const visible = useAppStore((state) => selectChatResourcesVisible(state, scope));
	const loading = useAppStore((state) => selectChatResourcesLoading(state, scope));
	const staleness = useAppStore((state) => selectChatResourcesStaleness(state, scope));
	const authoritative = useAppStore((state) => selectChatResourceAuthority(state, scope));
	const status = useAppStore((state) => state.status);
	const generation = useAppStore((state) => state.connectionGeneration);
	const welcome = useAppStore((state) => state.welcomeGeneration);
	const protocol = useAppStore((state) => state.protocolVersion);
	const alive = useAppStore((state) => isChatResourceScopeAlive(state, scope));
	const supported = supportsChatResources(protocol);
	const knownUnsupported = isChatResourcesKnownUnsupported(protocol);
	const supportsMcp = selectSupportsMcp({ protocolVersion: protocol });
	const groups = useMemo(
		() => selectChatResourceGroups(projection?.snapshot, supportsMcp, projection?.older),
		[projection?.snapshot, supportsMcp, projection?.older],
	);
	const pageable = supportsResourceHistory(protocol) && !!projection?.snapshot?.history;
	const sync = useRef<ReturnType<typeof acquireChatResourceSync> | null>(null);
	const controls = useRef<ReturnType<typeof createChatResourceControls> | null>(null);
	const [actionState, setActionState] = useState<{
		scope: ChatResourceScope;
		generation: number;
		actions: ResourceActionState;
	} | null>(null);
	const actions =
		actionState?.scope === scope && actionState.generation === generation
			? actionState.actions
			: EMPTY_RESOURCE_ACTIONS;

	useEffect(() => {
		setActionState(null);
		if (status !== "connected" || !supported || !alive) return;
		const transport = getTransport();
		const reader = acquireChatResourceSync(scope, {
			state: useAppStore.getState,
			read: () => transport.request("session.resources", scope),
			...(supportsResourceHistory(protocol)
				? {
						readHistory: (kind: ResourceKind, before: ResourceHistoryCursor, limit: number) =>
							transport.request("session.resourceHistory", { ...scope, kind, before, limit }),
					}
				: {}),
			subscribe: (invalidate) =>
				transport.subscribe(WS_CHANNELS.sessionResourcesChanged, (payload) =>
					invalidate(payload as ChatResourceScope),
				),
		});
		const controller = createChatResourceControls(scope, {
			state: useAppStore.getState,
			stopCommand: (commandId) =>
				transport.request("backgroundCommand.stop", { ...scope, commandId }),
			stopSubagent: (childSessionId) =>
				transport.request("subagent.stop", {
					workspaceId,
					parentSessionId: sessionId,
					childSessionId,
				}),
			...(supportsSubagentBatches(protocol)
				? {
						stopBatch: (batchId: string) =>
							transport.request("subagentBatch.stop", { ...scope, batchId }),
					}
				: {}),
			stopAll: () =>
				transport.request("subagent.stopAll", { workspaceId, parentSessionId: sessionId }),
			setMcpEnabled: (name, enabled) =>
				transport.request("mcp.setSessionOverride", { ...scope, name, enabled }),
			reconnectMcp: (name) => transport.request("mcp.reconnect", { ...scope, name }),
			...(supportsResourceHistory(protocol)
				? {
						readHistory: (kind: ResourceKind, before: ResourceHistoryCursor) =>
							transport.request("session.resourceHistory", { ...scope, kind, before }),
					}
				: {}),
			onChange: (actions) => setActionState({ scope, generation, actions }),
		});
		sync.current = reader;
		controls.current = controller;
		return () => {
			reader.release();
			controller.dispose();
			sync.current = null;
			controls.current = null;
		};
	}, [scope, workspaceId, sessionId, status, supported, alive, generation, welcome, protocol]);

	const loadOlder = useCallback((kind: ResourceKind) => controls.current?.loadOlder(kind), []);
	return {
		visible,
		loading,
		staleness,
		authoritative,
		knownUnsupported,
		projection,
		groups,
		actions,
		retry: useCallback(() => sync.current?.refresh(), []),
		stopCommand: useCallback((id: string) => controls.current?.stopCommand(id), []),
		stopSubagent: useCallback((id: string) => controls.current?.stopSubagent(id), []),
		stopBatch: useCallback((batchId: string) => controls.current?.stopBatch(batchId), []),
		stopAll: useCallback(() => controls.current?.stopAll(), []),
		setMcpEnabled: useCallback(
			(name: string, enabled: boolean) => controls.current?.setMcpEnabled(name, enabled),
			[],
		),
		reconnectMcp: useCallback((name: string) => controls.current?.reconnectMcp(name), []),
		retained: pageable,
		loadOlder: pageable ? loadOlder : undefined,
	};
}

export interface CommandLogState {
	result: BackgroundCommandOutputResult | null;
	error: string | null;
}

export function startCommandLogPolling(
	scope: ChatResourceScope & { commandId: string },
	deps: {
		state: () => ResourceStore;
		read: () => Promise<BackgroundCommandOutputResult>;
		onResult: (result: BackgroundCommandOutputResult) => void;
		onError: (error: string) => void;
		scheduler?: DetailPollScheduler;
	},
) {
	const connectionGeneration = deps.state().connectionGeneration;
	const current = () =>
		isChatResourceConnectionCurrent(deps.state(), { ...scope, connectionGeneration });
	return startDetailPolling({
		read: async () => {
			if (!current()) throw new Error("Resource connection changed.");
			const result = await deps.read();
			if (
				result.available &&
				(result.command.id !== scope.commandId || result.command.sessionId !== scope.sessionId)
			)
				throw new Error("Command output belongs to another resource.");
			return result;
		},
		isLive: (result) => current() && result.available && isActiveBackgroundCommand(result.command),
		isPermanentError: (error) => !current() || wsErrorCode(error) === "RESOURCE_UNAVAILABLE",
		onResult: (result) => {
			if (current()) deps.onResult(result);
		},
		onError: (error) => {
			if (!current()) return;
			if (wsErrorCode(error) === "RESOURCE_UNAVAILABLE") deps.onResult({ available: false });
			else deps.onError(errorText(error));
		},
		...(deps.scheduler ? { scheduler: deps.scheduler } : {}),
	});
}

export function useCommandLog(workspaceId: string, sessionId: string, commandId: string | null) {
	const generation = useAppStore((state) => state.connectionGeneration);
	const ready = useAppStore(
		(state) =>
			state.status === "connected" &&
			supportsChatResources(state.protocolVersion) &&
			isChatResourceScopeAlive(state, { workspaceId, sessionId }),
	);
	const [stored, setStored] = useState<{
		key: string;
		generation: number;
		state: CommandLogState;
	} | null>(null);
	const poller = useRef<ReturnType<typeof startDetailPolling> | null>(null);
	const key = JSON.stringify([workspaceId, sessionId, commandId]);
	useEffect(() => {
		if (!commandId || !ready) return;
		const polling = startCommandLogPolling(
			{ workspaceId, sessionId, commandId },
			{
				state: useAppStore.getState,
				read: () =>
					getTransport().request("backgroundCommand.output", { workspaceId, sessionId, commandId }),
				onResult: (result) => setStored({ key, generation, state: { result, error: null } }),
				onError: (error) =>
					setStored((previous) => ({
						key,
						generation,
						state: { result: previous?.key === key ? previous.state.result : null, error },
					})),
			},
		);
		poller.current = polling;
		return () => {
			polling.dispose();
			poller.current = null;
		};
	}, [workspaceId, sessionId, commandId, ready, generation, key]);
	return {
		...(stored?.key === key ? stored.state : { result: null, error: null }),
		stale: !ready || (stored?.key === key && stored.generation !== generation),
		retry: () => poller.current?.refresh(),
	};
}
