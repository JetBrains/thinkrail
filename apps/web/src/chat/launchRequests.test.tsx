import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { ISOLATED_SETUP_TIMEOUT_MS, PROTOCOL_VERSION } from "@thinkrail/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";

const TRANSPORT_DEFAULT_TIMEOUT_MS = 60_000;
const SETUP_MS = 90_000;

interface Sent {
	method: string;
	params: unknown;
	timeoutMs: number | undefined;
}

const sent: Sent[] = [];
const actualTransport = await import("../transport");
mock.module("../transport", () => ({
	...actualTransport,
	getTransport: () => ({
		request: (method: string, params: unknown, options?: { timeoutMs?: number }) => {
			sent.push({ method, params, timeoutMs: options?.timeoutMs });
			if (method === "subagent.list") return Promise.resolve([]);
			if ((options?.timeoutMs ?? TRANSPORT_DEFAULT_TIMEOUT_MS) <= SETUP_MS)
				return Promise.reject(new actualTransport.RequestTimeoutError("Request timed out"));
			return Promise.resolve(
				method === "subagent.start"
					? { childSessionId: "worker-1" }
					: {
							childSessionId: "planner-1",
							planPath: "/w/.thinkrail/context/plans/planner-1.md",
							writtenAt: 1,
							decision: "isolated",
							workerSessionId: "worker-1",
						},
			);
		},
	}),
}));
const { useAppStore } = await import("../store");
const { useAgentInvocation } = await import("./useAgentInvocation");
const { usePlanCards } = await import("./usePlanCards");

type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
const globals = globalThis as ReactGlobals;
const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };
const initial = useAppStore.getInitialState();

beforeAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals.window = {
		event: undefined,
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	};
});
afterAll(() => {
	useAppStore.setState(initial, true);
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
});
beforeEach(() => {
	sent.length = 0;
	useAppStore.setState(initial, true);
	useAppStore.setState({ protocolVersion: PROTOCOL_VERSION, status: "connected" });
});

function headlessRoot() {
	const noop = () => {};
	return createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		textContent: "",
		addEventListener: noop,
		removeEventListener: noop,
		ownerDocument: { nodeType: 9, addEventListener: noop, removeEventListener: noop },
	} as unknown as Element);
}

async function mounted<T>(use: () => T): Promise<{ value: () => T; unmount: () => Promise<void> }> {
	let value: T | undefined;
	function Probe() {
		value = use();
		return null;
	}
	const root = headlessRoot();
	await act(async () => root.render(<Probe />));
	return {
		value: () => {
			if (value === undefined) throw new Error("not rendered");
			return value;
		},
		unmount: () => act(async () => root.unmount()),
	};
}

test("@agent waits out an isolated worktree's 90-second setup and reports the run it started", async () => {
	const hook = await mounted(() => useAgentInvocation("w1", "s1", "@worker build it", () => {}));
	const start = hook.value().start;
	if (!start) throw new Error("no start");
	const disposition = await act(() => start({ agent: "worker", task: "build it", head: 0 }));
	expect(disposition).toEqual({ accepted: true });
	const request = sent.find((entry) => entry.method === "subagent.start");
	expect(request?.timeoutMs).toBeGreaterThan(ISOLATED_SETUP_TIMEOUT_MS);
	await hook.unmount();
});

test("In a worktree waits out the same setup and takes the decision", async () => {
	const hook = await mounted(() =>
		usePlanCards({
			workspaceId: "w1",
			sessionId: "s1",
			workspaceRoot: "/w",
			catalog: null,
			menu: null,
			chatModel: null,
			models: [],
			onOpenFile: undefined,
		}),
	);
	const decide = hook.value().decide;
	if (!decide) throw new Error("no decide");
	await act(() =>
		decide({
			childSessionId: "planner-1",
			planPath: "/w/.thinkrail/context/plans/planner-1.md",
			decision: "isolated",
		}),
	);
	const request = sent.find((entry) => entry.method === "subagent.decidePlan");
	expect(request?.timeoutMs).toBeGreaterThan(ISOLATED_SETUP_TIMEOUT_MS);
	await hook.unmount();
});
