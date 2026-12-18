import { afterAll, beforeAll, expect, test } from "bun:test";
import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import { act, type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "@/store";
import { type AgentCatalog, useSubagentCatalog } from "./useSubagentCatalog";

type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
const globals = globalThis as ReactGlobals;
const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };
beforeAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals.window = {
		event: undefined,
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	};
});
afterAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
});
function headlessContainer() {
	const noop = () => {};
	return {
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		textContent: "",
		addEventListener: noop,
		removeEventListener: noop,
		ownerDocument: { nodeType: 9, addEventListener: noop, removeEventListener: noop },
	} as unknown as Element;
}
async function mount(node: ReactNode) {
	const root = createRoot(headlessContainer());
	await act(async () => root.render(node));
	return {
		rerender: (next: ReactNode) => act(async () => root.render(next)),
		unmount: () => act(async () => root.unmount()),
	};
}
const BUILTIN: SubagentCatalogEntry = {
	name: "worker",
	source: "builtin",
	description: "Implement work",
};
const PROJECT: SubagentCatalogEntry = {
	name: "private-project-role",
	source: "project",
	description: "Trusted only",
};
function host() {
	const pending: {
		workspaceId: string | undefined;
		resolve: (entries: SubagentCatalogEntry[]) => void;
		reject: () => void;
	}[] = [];
	const read = (workspaceId: string | undefined) =>
		new Promise<SubagentCatalogEntry[]>((resolve, reject) => {
			pending.push({ workspaceId, resolve, reject: () => reject(new Error("offline")) });
		});
	return { pending, read };
}
function Probe({
	workspaceId,
	trusted = true,
	generation = 1,
	read,
	changed,
}: {
	workspaceId?: string;
	trusted?: boolean;
	generation?: number;
	read: (workspaceId: string | undefined) => Promise<SubagentCatalogEntry[]>;
	changed: (catalog: AgentCatalog, refresh: () => void, checkingLocks: boolean) => void;
}) {
	const { catalog, refresh, checkingLocks } = useSubagentCatalog(
		workspaceId,
		trusted,
		generation,
		read,
	);
	useEffect(() => {
		changed(catalog, refresh, checkingLocks);
	}, [catalog, refresh, checkingLocks, changed]);
	return null;
}
function observer() {
	const seen: AgentCatalog[] = [];
	let refresh = () => {};
	let checkingLocks = false;
	return {
		seen,
		get checkingLocks() {
			return checkingLocks;
		},
		changed: (catalog: AgentCatalog, nextRefresh: () => void, checking: boolean) => {
			checkingLocks = checking;
			seen.push(catalog);
			refresh = nextRefresh;
		},
		refresh: () => act(async () => refresh()),
	};
}

test("workspace changes hide held rows immediately and discard stale successes and failures", async () => {
	const server = host();
	const obs = observer();
	const props = { read: server.read, changed: obs.changed };
	const view = await mount(<Probe workspaceId="a" {...props} />);
	await act(async () => server.pending[0]?.resolve([PROJECT]));
	expect(obs.seen.at(-1)).toEqual([PROJECT]);
	await obs.refresh();
	expect(obs.seen.at(-1)).toBe("loading");
	await view.rerender(<Probe workspaceId="b" {...props} />);
	expect(obs.seen.at(-1)).toBe("loading");
	await act(async () => server.pending[1]?.reject());
	expect(obs.seen.at(-1)).toBe("loading");
	await act(async () => server.pending[2]?.resolve([BUILTIN]));
	expect(obs.seen.at(-1)).toEqual([BUILTIN]);
	await view.unmount();
});

test("trust revocation clears project entries and ignores in-flight trusted reads", async () => {
	const server = host();
	const obs = observer();
	const props = { workspaceId: "a", read: server.read, changed: obs.changed };
	const view = await mount(<Probe {...props} />);
	const previous = useAppStore.getState();
	try {
		await act(async () => server.pending[0]?.resolve([BUILTIN, PROJECT]));
		await act(async () => useAppStore.getState().noteProviderChanged());
		expect(obs.seen.at(-1)).toEqual([BUILTIN, PROJECT]);
		await view.rerender(<Probe {...props} trusted={false} />);
		expect(obs.seen.at(-1)).toBe("loading");
		await act(async () => server.pending[1]?.resolve([PROJECT]));
		expect(obs.seen.at(-1)).toBe("loading");
		await act(async () => server.pending[2]?.resolve([BUILTIN]));
		expect(obs.seen.at(-1)).toEqual([BUILTIN]);
	} finally {
		await view.unmount();
		useAppStore.setState(previous);
	}
});

test("mount, reconnect and manual Refresh re-read; failed reads retry and no-workspace requests stay unscoped", async () => {
	const server = host();
	const obs = observer();
	const props = { read: server.read, changed: obs.changed, trusted: false };
	const view = await mount(<Probe {...props} />);
	expect(server.pending[0]?.workspaceId).toBeUndefined();
	await act(async () => server.pending[0]?.reject());
	expect(obs.seen.at(-1)).toBe("failed");
	await obs.refresh();
	expect(obs.seen.at(-1)).toBe("loading");
	await act(async () => server.pending[1]?.resolve([]));
	expect(obs.seen.at(-1)).toEqual([]);
	await view.rerender(<Probe {...props} generation={2} />);
	expect(obs.seen.at(-1)).toBe("loading");
	expect(server.pending).toHaveLength(3);
	await view.unmount();
	await act(async () => server.pending[2]?.resolve([BUILTIN]));
	const reopened = await mount(<Probe {...props} generation={2} />);
	expect(server.pending).toHaveLength(4);
	expect(obs.seen.at(-1)).toBe("loading");
	await reopened.unmount();
});

test("adding a base model reloads suffix locks and discards an older editable roster", async () => {
	const server = host();
	const obs = observer();
	const editable = { ...BUILTIN, model: "provider/model:high" };
	const locked = { ...editable, thinking: "high" as const };
	const previous = useAppStore.getState();
	const view = await mount(<Probe read={server.read} changed={obs.changed} />);
	try {
		await act(async () => server.pending[0]?.resolve([editable]));
		expect(obs.seen.at(-1)).toEqual([editable]);
		await act(async () => useAppStore.getState().noteProviderChanged());
		expect(obs.seen.at(-1)).toEqual([editable]);
		expect(obs.checkingLocks).toBe(true);
		await act(async () =>
			useAppStore.setState({
				models: [
					{
						provider: "provider",
						id: "model",
						name: "Base",
						contextWindow: 1000,
						reasoning: true,
						thinkingLevels: ["off", "high"],
					},
				],
			}),
		);
		expect(obs.seen.at(-1)).toEqual([editable]);
		expect(obs.checkingLocks).toBe(true);
		await act(async () => server.pending[2]?.resolve([locked]));
		expect(obs.checkingLocks).toBe(false);
		await act(async () => server.pending[1]?.resolve([editable]));
		expect(obs.seen.at(-1)).toEqual([locked]);
		await act(async () => useAppStore.setState({ models: [...useAppStore.getState().models] }));
		expect(server.pending).toHaveLength(3);
		await act(async () => useAppStore.setState({ models: [] }));
		expect(obs.checkingLocks).toBe(true);
		await act(async () => server.pending[3]?.reject());
		expect(obs.seen.at(-1)).toBe("failed");
		expect(obs.checkingLocks).toBe(false);
	} finally {
		await view.unmount();
		useAppStore.setState(previous);
	}
});

test("provider disconnect discards a late suffix lock even when both model lists are empty", async () => {
	const server = host();
	const obs = observer();
	const editable = { ...BUILTIN, model: "provider/model:high" };
	const previous = useAppStore.getState();
	previous.setModelsForProviderVersion(previous.providerVersion, []);
	const view = await mount(<Probe read={server.read} changed={obs.changed} />);
	try {
		await act(async () => useAppStore.getState().noteProviderChanged());
		const current = useAppStore.getState();
		await act(async () => current.setModelsForProviderVersion(current.providerVersion, []));
		await act(async () => server.pending[1]?.resolve([editable]));
		await act(async () => server.pending[0]?.resolve([{ ...editable, thinking: "high" }]));
		expect(obs.seen.at(-1)).toEqual([editable]);
		expect(server.pending).toHaveLength(2);
	} finally {
		await view.unmount();
		useAppStore.setState(previous);
	}
});
