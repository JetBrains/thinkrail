import { afterAll, beforeAll, expect, test } from "bun:test";
import { PROTOCOL_VERSION, type SubagentCatalogEntry, type WireModel } from "@thinkrail/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "../store";
import { useBestOf } from "./useBestOf";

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
	useAppStore.setState({ protocolVersion: PROTOCOL_VERSION });
});
afterAll(() => {
	useAppStore.setState(initial, true);
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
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

const entry = (name: string, model?: string): SubagentCatalogEntry => ({
	name,
	description: name,
	source: "project",
	access: "edit",
	maxTurns: 40,
	...(model ? { model } : {}),
});

const model = (provider: string, id: string, name: string): WireModel => ({
	provider,
	id,
	name,
	contextWindow: 100_000,
	reasoning: false,
	thinkingLevels: [],
});

test("Best of N carries each agent's model pin into the dialog, by its name when it is a known model", async () => {
	const catalog = [entry("worker"), entry("fixer", "openai/gpt-5"), entry("tuner", "local-7b")];
	let state: ReturnType<typeof useBestOf> | undefined;
	function Probe() {
		state = useBestOf({
			workspaceId: "w1",
			sessionId: "s1",
			catalog,
			menu: { enabled: true, agents: catalog },
			chatModel: null,
			models: [model("openai", "gpt-5", "GPT-5")],
		});
		return null;
	}
	const root = headlessRoot();
	try {
		await act(async () => root.render(<Probe />));
		await act(async () => state?.open?.({ kind: "task", task: "Fix it." }));
		expect(state?.dialog?.agents).toEqual([
			{ name: "worker", maxTurns: 40 },
			{ name: "fixer", maxTurns: 40, model: { ref: "openai/gpt-5", name: "GPT-5" } },
			{ name: "tuner", maxTurns: 40, model: { ref: "local-7b", name: "local-7b" } },
		]);
	} finally {
		await act(async () => root.unmount());
	}
});
