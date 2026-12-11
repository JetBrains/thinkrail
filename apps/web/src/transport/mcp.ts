import {
	MCP_USER_SERVERS_PROTOCOL_VERSION,
	type McpListResult,
	WS_CHANNELS,
	type WsParams,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import {
	type ChatResourceScope,
	selectMcpRead,
	selectMcpWorkspaceStarting,
	useAppStore,
} from "../store";
import { getTransport } from "./wireTransport";

export type McpListMethod =
	| "mcp.list"
	| "mcp.add"
	| "mcp.update"
	| "mcp.remove"
	| "mcp.setProjectOverride"
	| "mcp.approve"
	| "mcp.revokeToolGrant"
	| "mcp.shareWithRepo";

export const MCP_STARTING_POLL_MS: readonly number[] = [1_000, 2_000, 3_000, 5_000, 8_000, 13_000];

export type UserMcpListMethod =
	| "mcp.list"
	| "mcp.add"
	| "mcp.update"
	| "mcp.remove"
	| "mcp.setUserServer";

interface ListTail {
	connectionGeneration: number;
	method: McpListMethod | UserMcpListMethod;
	request: Promise<McpListResult>;
	dispatched: () => boolean;
}

const listTails = new Map<string, ListTail>();
const userListTails = new Map<"user", ListTail>();

function enqueueList<K extends string>(
	tails: Map<K, ListTail>,
	key: K,
	connectionGeneration: number,
	method: ListTail["method"],
	dispatch: () => Promise<McpListResult>,
	fresh: boolean,
): Promise<McpListResult> {
	const tail = tails.get(key);
	const pending = tail?.connectionGeneration === connectionGeneration ? tail : undefined;
	if (method === "mcp.list" && pending?.method === "mcp.list" && (!fresh || !pending.dispatched()))
		return pending.request;
	let dispatched = false;
	const start = () => {
		dispatched = true;
		return dispatch();
	};
	const request = (pending ? pending.request.then(start, start) : start()).finally(() => {
		if (tails.get(key)?.request === request) tails.delete(key);
	});
	tails.set(key, { connectionGeneration, method, request, dispatched: () => dispatched });
	return request;
}

/** `fresh` reads after a write made elsewhere (a pi settings switch): it shares only a read not yet sent. */
export interface McpListOptions {
	fresh?: boolean;
}

export function requestMcpList<M extends McpListMethod>(
	method: M,
	params: WsParams<M>,
	options: McpListOptions = {},
): Promise<McpListResult> {
	const scope =
		params.workspaceId === undefined
			? null
			: selectMcpRead(useAppStore.getState(), params.workspaceId);
	if (!scope) return Promise.reject(new Error(t("app.transport.mcpUnavailable")));
	const { workspaceId, connectionGeneration } = scope;
	return enqueueList(
		listTails,
		workspaceId,
		connectionGeneration,
		method,
		async () => {
			const read = selectMcpRead(useAppStore.getState(), workspaceId);
			if (!read || read.connectionGeneration !== connectionGeneration)
				throw new Error(t("app.transport.mcpUnavailable"));
			const result = await getTransport().request(method, params);
			useAppStore.getState().installMcpList(read, result);
			return result;
		},
		options.fresh === true,
	);
}

export function supportsUserMcp(protocolVersion: number | null): boolean {
	return protocolVersion !== null && protocolVersion >= MCP_USER_SERVERS_PROTOCOL_VERSION;
}

function userMcpGeneration(): number | null {
	const { status, protocolVersion, connectionGeneration } = useAppStore.getState();
	return status === "connected" && supportsUserMcp(protocolVersion) ? connectionGeneration : null;
}

export function requestUserMcpList<M extends UserMcpListMethod>(
	method: M,
	params: WsParams<M> & { workspaceId?: never },
	options: McpListOptions = {},
): Promise<McpListResult> {
	const connectionGeneration = userMcpGeneration();
	if (connectionGeneration === null)
		return Promise.reject(new Error(t("app.transport.mcpUnavailable")));
	return enqueueList(
		userListTails,
		"user",
		connectionGeneration,
		method,
		async () => {
			if (userMcpGeneration() !== connectionGeneration)
				throw new Error(t("app.transport.mcpUnavailable"));
			return getTransport().request(method, params);
		},
		options.fresh === true,
	);
}

export interface McpWatchDeps {
	read: () => Promise<unknown>;
	starting: () => boolean;
	subscribe: (listener: () => void) => () => void;
	setTimer: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
	onRead?: (error: unknown) => void;
}

export function startMcpWorkspaceWatch(deps: McpWatchDeps): () => void {
	let disposed = false;
	let reading = false;
	let attempt = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const schedule = () => {
		if (disposed || reading || timer !== null || !deps.starting()) return;
		const delay = MCP_STARTING_POLL_MS[attempt];
		if (delay === undefined) return;
		attempt += 1;
		timer = deps.setTimer(() => {
			timer = null;
			void run();
		}, delay);
	};
	const run = async () => {
		reading = true;
		let failure: unknown = null;
		try {
			await deps.read();
		} catch (error) {
			failure = error;
		}
		reading = false;
		if (disposed) return;
		deps.onRead?.(failure);
		schedule();
	};
	const unsubscribe = deps.subscribe(() => {
		if (deps.starting()) schedule();
		else attempt = 0;
	});
	void run();
	return () => {
		disposed = true;
		unsubscribe();
		if (timer !== null) deps.clearTimer(timer);
	};
}

export function watchMcpWorkspace(
	workspaceId: string,
	onRead?: (error: unknown) => void,
	options: McpListOptions = {},
): () => void {
	return startMcpWorkspaceWatch({
		read: () => requestMcpList("mcp.list", { workspaceId }, options),
		starting: () => selectMcpWorkspaceStarting(useAppStore.getState(), workspaceId),
		subscribe: (listener) => useAppStore.subscribe(listener),
		setTimer: (run, ms) => setTimeout(run, ms),
		clearTimer: (timer) => clearTimeout(timer),
		...(onRead ? { onRead } : {}),
	});
}

export interface McpChatReloadDeps {
	read: () => Promise<unknown>;
	/** The chats holding MCP status in this workspace: a chat joins only once it owns MCP. */
	owners: () => readonly string[];
	subscribeStore: (listener: () => void) => () => void;
	subscribeResources: (listener: (sessionId: string) => void) => () => void;
	setTimer: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
}

export function startMcpChatReloadWatch(deps: McpChatReloadDeps): () => void {
	let disposed = false;
	let reading = false;
	let again = false;
	let attempt = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let owners = deps.owners().join("\n");
	const schedule = () => {
		if (disposed || reading || timer !== null) return;
		const delay = MCP_STARTING_POLL_MS[attempt];
		if (delay === undefined) return;
		attempt += 1;
		timer = deps.setTimer(() => {
			timer = null;
			void run();
		}, delay);
	};
	const run = async () => {
		reading = true;
		await deps.read().catch(() => {});
		reading = false;
		if (disposed) return;
		if (again) {
			again = false;
			void run();
		} else schedule();
	};
	const restart = () => {
		if (disposed) return;
		attempt = 0;
		if (timer !== null) {
			deps.clearTimer(timer);
			timer = null;
		}
		if (reading) again = true;
		else void run();
	};
	const unsubscribeStore = deps.subscribeStore(() => {
		const next = deps.owners().join("\n");
		if (next === owners) return;
		owners = next;
		restart();
	});
	const unsubscribeResources = deps.subscribeResources((sessionId) => {
		if (!deps.owners().includes(sessionId)) restart();
	});
	schedule();
	return () => {
		disposed = true;
		unsubscribeStore();
		unsubscribeResources();
		if (timer !== null) deps.clearTimer(timer);
	};
}

const NO_OWNERS: readonly string[] = [];

export function watchMcpChatReload(workspaceId: string): () => void {
	return startMcpChatReloadWatch({
		read: () => requestMcpList("mcp.list", { workspaceId }, { fresh: true }),
		owners: () => {
			const sessions = useAppStore.getState().mcpByWorkspace[workspaceId]?.sessions;
			return sessions ? Object.keys(sessions).sort() : NO_OWNERS;
		},
		subscribeStore: (listener) => useAppStore.subscribe(listener),
		subscribeResources: (listener) =>
			getTransport().subscribe(WS_CHANNELS.sessionResourcesChanged, (payload) => {
				const scope = payload as ChatResourceScope;
				if (scope.workspaceId === workspaceId) listener(scope.sessionId);
			}),
		setTimer: (run, ms) => setTimeout(run, ms),
		clearTimer: (timer) => clearTimeout(timer),
	});
}
