import { expect, test } from "bun:test";
import type { DelegationRunDetails } from "@thinkrail/contracts";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCard } from "./AgentCard";
import {
	agentSummary,
	completionReport,
	readRunDetails,
	reportTeaser,
	runCounters,
	usageCounters,
	withoutModelWarning,
} from "./runDetails";

function details(overrides: Partial<DelegationRunDetails> = {}): DelegationRunDetails {
	return {
		childSessionId: "child-1",
		roleName: "scout",
		task: "map the repo",
		status: "running",
		model: "anthropic/claude-test",
		usage: {
			input: 25_100,
			output: 5_300,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0.04,
			turns: 12,
			contextTokens: 30_000,
		},
		durationMs: 45_000,
		activity: 'bash: rg -n "createServer"',
		...overrides,
	};
}

function props(overrides: Partial<ToolRenderProps> = {}): ToolRenderProps {
	return {
		toolCallId: "tc1",
		toolName: "Agent",
		args: { subagent_type: "scout", task: "map the repo" },
		result: { content: [{ type: "text", text: "running" }], details: details() },
		status: "running",
		streaming: false,
		workspaceRoot: undefined,
		...overrides,
	};
}

test("readRunDetails narrows a result's details and rejects malformed shapes", () => {
	expect(readRunDetails({ content: [], details: details() })?.childSessionId).toBe("child-1");
	expect(readRunDetails({ content: [], details: {} })).toBeUndefined();
	expect(readRunDetails({ content: [] })).toBeUndefined();
	expect(readRunDetails(undefined)).toBeUndefined();
	expect(readRunDetails("plain text")).toBeUndefined();
	expect(
		readRunDetails({ details: { childSessionId: "c", status: "running", task: "t" } }),
	).toBeUndefined();
	expect(
		readRunDetails({ content: [], details: details({ status: "done" as never }) }),
	).toBeUndefined();
	expect(
		readRunDetails({
			content: [],
			details: { ...details(), usage: {} as never },
		}),
	).toBeUndefined();
});

test("runCounters formats turns/tokens/cost/duration, skipping zeros", () => {
	expect(runCounters(currentTranslator(), details())).toEqual([
		"12 turns",
		"30k tok",
		"$0.040",
		"45s",
	]);
	expect(runCounters(currentTranslator(), details(), "split")).toEqual([
		"12 turns",
		"in 25k / out 5.3k",
		"$0.040",
		"45s",
	]);
	const fresh = details({
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			cost: 0,
			turns: 0,
			contextTokens: 0,
		},
		durationMs: 0,
	});
	expect(runCounters(currentTranslator(), fresh)).toEqual([]);
});

test("agentSummary is the live collapsed-header line, per status", () => {
	expect(agentSummary(props({ result: undefined }), currentTranslator())).toBe(
		"scout: map the repo",
	);
	expect(agentSummary(props(), currentTranslator())).toBe(
		'scout · 12 turns · 30k tok · $0.040 · 45s · bash: rg -n "createServer"',
	);
	expect(
		agentSummary(
			props({ result: { details: details({ status: "queued", usage: details().usage }) } }),
			currentTranslator(),
		),
	).toContain("scout · queued");
	expect(
		agentSummary(
			props({ result: { details: details({ status: "completed" }) } }),
			currentTranslator(),
		),
	).toBe("scout · 12 turns · 30k tok · $0.040 · 45s");
	expect(
		agentSummary(
			props({ args: { subagent_type: "scout", task: "t", run_in_background: true } }),
			currentTranslator(),
		),
	).toContain("background");
	expect(
		agentSummary(
			props({
				toolName: "get_subagent_result",
				args: { session_id: "child-1" },
				result: undefined,
			}),
			currentTranslator(),
		),
	).toBe("child-1");
});

test("usage counters leave run time to the caller; run counters append it", () => {
	const t = currentTranslator();
	expect(usageCounters(t, details())).toEqual(["12 turns", "30k tok", "$0.040"]);
	expect(runCounters(t, details())).toEqual([...usageCounters(t, details()), "45s"]);
});

test("the completion report drops pi-subagents' header and teases its first readable line", () => {
	const report = completionReport(
		'Subagent "reviewer" (01JX.child) completed:\n\n## **Verdict:** approve\n\n- nit: one owner',
	);
	expect(report).toBe("## **Verdict:** approve\n\n- nit: one owner");
	expect(reportTeaser(report)).toBe("Verdict: approve");
	expect(reportTeaser("\n\n- `first` item")).toBe("first item");
	expect(completionReport("plain report without a header")).toBe("plain report without a header");
	expect(reportTeaser("")).toBe("");
});

test("Agent exposes fallback even at background acknowledgement and does not repeat it in errors or reports", () => {
	const warning = "Missing model. Using parent.";
	const text = `Warning: ${warning}\n\nStarted a child`;
	const ack = props({
		args: { run_in_background: true },
		status: "done",
		result: { details: details({ modelWarning: warning }), content: [{ type: "text", text }] },
	});
	expect(agentSummary(ack, currentTranslator())).toContain("Model fallback");
	const html = renderToStaticMarkup(createElement(AgentCard, ack));
	expect(html.match(/Missing model/g)).toHaveLength(1);
	expect(html).not.toContain("Started a child");
	const error = props({
		status: "error",
		result: {
			details: details({ modelWarning: warning, status: "error" }),
			content: [{ type: "text", text: `Subagent failed: Warning: ${warning}\n\nError details` }],
		},
	});
	const failure = renderToStaticMarkup(createElement(AgentCard, error));
	expect(failure.match(/Missing model/g)).toHaveLength(1);
	expect(failure).toContain("Subagent failed: Error details");
	expect(withoutModelWarning(text, warning)).toBe("Started a child");
	expect(withoutModelWarning(text, "different")).toBe(text);
});

test("terminal envelopes keep the reason without duplicating a trailing warning", () => {
	const warning = "Missing model. Using parent.";
	for (const [status, reason] of [
		["error", "child failed"],
		["aborted", "Run aborted (cancelled)."],
	] as const) {
		const body = `${reason}\n\nWarning: ${warning}`;
		const completion = `Subagent "scout" (child-1) ${status}:\n\n${body}`;
		expect(withoutModelWarning(completionReport(completion), warning)).toBe(reason);
		expect(withoutModelWarning(`${body}\n\npartial`, warning)).toBe(`${reason}\n\npartial`);
		const prefix = status === "error" ? 'Subagent "scout" (child-1) failed: ' : "";
		const text = prefix + body;
		expect(withoutModelWarning(text, warning)).toBe(prefix + reason);
		const card = props({
			status: status === "error" ? "error" : "done",
			result: {
				details: details({ status, modelWarning: warning }),
				content: [{ type: "text", text }],
			},
		});
		const html = renderToStaticMarkup(createElement(AgentCard, card));
		expect(html.match(/Missing model/g)).toHaveLength(1);
		if (status === "error") expect(html).toContain(reason);
	}
});
