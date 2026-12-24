import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { PROTOCOL_VERSION } from "@thinkrail/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "../store";
import * as wireTransport from "../transport/wireTransport";
import { usePresenceReport } from "./sharedChatWire";

type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
const globals = globalThis as ReactGlobals;
const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };

let sent: unknown[];
let wire: Mock<typeof wireTransport.getTransport>;

beforeEach(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals.window = {
		event: undefined,
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	};
	sent = [];
	wire = spyOn(wireTransport, "getTransport").mockReturnValue({
		request: async (method: string, params: unknown) => {
			sent.push({ method, params });
			return { ok: true };
		},
	} as unknown as ReturnType<typeof wireTransport.getTransport>);
});
afterEach(() => {
	wire.mockRestore();
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
	useAppStore.setState(useAppStore.getInitialState(), true);
});

function headlessContainer(): Element {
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

function Viewer() {
	usePresenceReport("chat-1", "");
	return null;
}

const status = (next: "connected" | "disconnected") =>
	act(async () => useAppStore.getState().setStatus(next));
const welcome = () =>
	act(async () => useAppStore.getState().installWelcomeSnapshot(PROTOCOL_VERSION, [], []));
const LOOKS = { method: "presence.update", params: { sessionId: "chat-1", typing: false } };

test("a chat on screen is reported again after each reconnect, once the host's welcome came", async () => {
	await status("connected");
	await welcome();
	const root = createRoot(headlessContainer());
	await act(async () => root.render(<Viewer />));
	expect(sent).toEqual([LOOKS]);

	await status("disconnected");
	await status("connected");
	expect(sent).toEqual([LOOKS]);
	await welcome();
	expect(sent).toEqual([LOOKS, LOOKS]);
	await act(async () => root.unmount());
});
