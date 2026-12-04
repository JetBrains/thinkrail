import { afterAll, beforeAll, expect, test } from "bun:test";
import type { RepeatHintAction, RepeatMatch } from "@thinkrail/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
	REPEAT_CHECK_DELAY_MS,
	REPEAT_INDEXING_RETRY_MS,
	type RepeatHintState,
	type RepeatHintWire,
	type SentPrompt,
	useRepeatHint,
} from "./useRepeatHint";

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

const TEXT =
	"We need to review carefully PR. Check it, name workspace/chat related to the PR title. https://x.dev/pull/1";

const MATCH: RepeatMatch = {
	fingerprint: "rfp",
	sessions: 4,
	since: 0,
	pick: "skill",
	variables: ["https://x.dev/pull/1"],
	drafts: {
		name: "review-pr",
		description: "d",
		skillBody: "b",
		templateBody: "t",
		argumentHint: "<url>",
		rule: "r",
	},
};

function fakeWire() {
	const reports: [RepeatHintAction, string | undefined][] = [];
	const checks: string[] = [];
	const wire: RepeatHintWire = {
		check: async ({ text }) => {
			checks.push(text);
			return { match: text === TEXT ? MATCH : null };
		},
		report: (action, fingerprint) => reports.push([action, fingerprint]),
	};
	return { wire, reports, checks };
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

function mount(sessionId: string, wire: RepeatHintWire) {
	let state: RepeatHintState | null = null;
	function Probe({ draft, lastSent }: { draft: string; lastSent: SentPrompt | null }) {
		state = useRepeatHint({ enabled: true, draft, location: { sessionId }, lastSent, wire });
		return null;
	}
	const root = headlessRoot();
	return {
		render: (draft: string, lastSent: SentPrompt | null = null) =>
			act(async () => root.render(<Probe draft={draft} lastSent={lastSent} />)),
		get: () => state as RepeatHintState | null,
		unmount: () => act(async () => root.unmount()),
	};
}

test("a match shown while drafting stays, marked sent, when the send clears the draft in the same render", async () => {
	const { wire, reports } = fakeWire();
	const hook = mount("chat-a", wire);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	expect(hook.get()?.view).toEqual({ kind: "match", match: MATCH, sent: false });
	await hook.render("", { text: TEXT, seq: 1 });
	await wait(20);
	expect(hook.get()?.view).toEqual({ kind: "match", match: MATCH, sent: true });
	expect(reports).toEqual([["shown", undefined]]);
	await hook.render("", { text: "something else entirely, a new prompt here", seq: 2 });
	await wait(20);
	expect(hook.get()?.view).toBeNull();
	await hook.unmount();
});

test("pasting and sending before the pause still shows the hint for the sent text", async () => {
	const { wire } = fakeWire();
	const hook = mount("chat-b", wire);
	await hook.render(TEXT);
	await hook.render("", { text: TEXT, seq: 1 });
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	expect(hook.get()?.view).toEqual({ kind: "match", match: MATCH, sent: true });
	await hook.unmount();
});

test("dismiss hides the text for this chat and reports it; never reports the fingerprint", async () => {
	const { wire, reports } = fakeWire();
	const hook = mount("chat-c", wire);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	await act(async () => hook.get()?.dismiss());
	expect(hook.get()?.view).toBeNull();
	await hook.render(`${TEXT} `);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	expect(hook.get()?.view).toBeNull();
	expect(reports.map(([action]) => action)).toEqual(["shown", "dismissed"]);
	await hook.unmount();

	const other = mount("chat-d", wire);
	await other.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	await act(async () => other.get()?.never());
	expect(reports.at(-1)).toEqual(["never", "rfp"]);
	await other.unmount();
});

test("a saved confirmation replaces the strip until the next send", async () => {
	const { wire, reports } = fakeWire();
	const hook = mount("chat-e", wire);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	await act(async () => hook.get()?.saved("skill", "Saved."));
	expect(hook.get()?.view).toEqual({ kind: "saved", message: "Saved." });
	expect(reports.at(-1)).toEqual(["skill", "rfp"]);
	await hook.render("/skill:review-pr https://x.dev/pull/1");
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	expect(hook.get()?.view).toEqual({ kind: "saved", message: "Saved." });
	await hook.render("", { text: "/skill:review-pr https://x.dev/pull/1", seq: 1 });
	await wait(20);
	expect(hook.get()?.view).toBeNull();
	await hook.unmount();
});

test("short drafts, URLs and slash commands never reach the host", async () => {
	const { wire, checks } = fakeWire();
	const hook = mount("chat-f", wire);
	for (const draft of ["continue", "https://x.dev/pull/1", "/review-pr https://x.dev/pull/1"]) {
		await hook.render(draft);
		await wait(REPEAT_CHECK_DELAY_MS + 20);
	}
	expect(checks).toEqual([]);
	await hook.unmount();
});

test("turning the setting off hides even a sent hint, and turning it on does not re-check an old send", async () => {
	const { wire, checks } = fakeWire();
	let state: RepeatHintState | null = null;
	function Probe({ enabled, lastSent }: { enabled: boolean; lastSent: SentPrompt | null }) {
		state = useRepeatHint({
			enabled,
			draft: "",
			location: { sessionId: "chat-g" },
			lastSent,
			wire,
		});
		return null;
	}
	const root = headlessRoot();
	const sent = { text: TEXT, seq: 1 };
	await act(async () => root.render(<Probe enabled lastSent={sent} />));
	await wait(20);
	expect((state as RepeatHintState | null)?.view).toEqual({
		kind: "match",
		match: MATCH,
		sent: true,
	});
	await act(async () => root.render(<Probe enabled={false} lastSent={sent} />));
	expect((state as RepeatHintState | null)?.view).toBeNull();
	const before = checks.length;
	await act(async () => root.render(<Probe enabled lastSent={sent} />));
	await wait(20);
	expect(checks.length).toBe(before);
	expect((state as RepeatHintState | null)?.view).toBeNull();
	await act(async () => root.unmount());
});

test("switching the setting off also drops a saved confirmation", async () => {
	const { wire } = fakeWire();
	let state: RepeatHintState | null = null;
	function Probe({ enabled }: { enabled: boolean }) {
		state = useRepeatHint({
			enabled,
			draft: TEXT,
			location: { sessionId: "chat-h" },
			lastSent: null,
			wire,
		});
		return null;
	}
	const read = () => state as RepeatHintState | null;
	const root = headlessRoot();
	await act(async () => root.render(<Probe enabled />));
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	await act(async () => read()?.saved("template", "Saved."));
	expect(read()?.view).toEqual({ kind: "saved", message: "Saved." });
	await act(async () => root.render(<Probe enabled={false} />));
	await act(async () => root.render(<Probe enabled />));
	expect(read()?.view).toBeNull();
	await act(async () => root.unmount());
});

test("a sent-text check that answers after the switch-off never brings the hint back", async () => {
	let answer: ((value: { match: RepeatMatch | null }) => void) | null = null;
	const wire: RepeatHintWire = {
		check: () =>
			new Promise((resolve) => {
				answer = resolve;
			}),
		report: () => {},
	};
	let state: RepeatHintState | null = null;
	function Probe({ enabled, lastSent }: { enabled: boolean; lastSent: SentPrompt | null }) {
		state = useRepeatHint({
			enabled,
			draft: "",
			location: { sessionId: "chat-i" },
			lastSent,
			wire,
		});
		return null;
	}
	const read = () => state as RepeatHintState | null;
	const root = headlessRoot();
	const sent = { text: TEXT, seq: 1 };
	await act(async () => root.render(<Probe enabled lastSent={sent} />));
	await act(async () => root.render(<Probe enabled={false} lastSent={sent} />));
	await act(async () =>
		(answer as ((value: { match: RepeatMatch | null }) => void) | null)?.({ match: MATCH }),
	);
	await act(async () => root.render(<Probe enabled lastSent={sent} />));
	await wait(20);
	expect(read()?.view).toBeNull();
	await act(async () => root.unmount());
});

test("a check answered while the history index is still building is retried until it answers", async () => {
	let calls = 0;
	const wire: RepeatHintWire = {
		check: async () => {
			calls += 1;
			return calls < 3 ? { match: null, indexing: true } : { match: MATCH };
		},
		report: () => {},
	};
	const hook = mount("chat-j", wire);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 2 * REPEAT_INDEXING_RETRY_MS + 200);
	expect(calls).toBe(3);
	expect(hook.get()?.view).toEqual({ kind: "match", match: MATCH, sent: false });
	await hook.unmount();
});

test("a sent-text check answered while the index builds is retried too", async () => {
	let calls = 0;
	const wire: RepeatHintWire = {
		check: async () => {
			calls += 1;
			return calls < 2 ? { match: null, indexing: true } : { match: MATCH };
		},
		report: () => {},
	};
	const hook = mount("chat-k", wire);
	await hook.render("", { text: TEXT, seq: 1 });
	await wait(REPEAT_INDEXING_RETRY_MS + 200);
	expect(calls).toBe(2);
	expect(hook.get()?.view).toEqual({ kind: "match", match: MATCH, sent: true });
	await hook.unmount();
});

test("the match names the text it was computed for while a newer draft waits for its check", async () => {
	const { wire } = fakeWire();
	const hook = mount("chat-l", wire);
	await hook.render(TEXT);
	await wait(REPEAT_CHECK_DELAY_MS + 50);
	await hook.render(`${TEXT}2`);
	expect(hook.get()?.match).toEqual(MATCH);
	expect(hook.get()?.matchText).toBe(TEXT);
	await hook.unmount();
});
