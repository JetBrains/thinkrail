import { afterAll, beforeAll, expect, test } from "bun:test";
import type {
	BackgroundCommandSummary,
	McpServerResourceSummary,
	SubagentResourceSummary,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ResourceDetailSubject } from "./ResourceDetailHeader";
import { ResourcesRoster } from "./ResourcesRoster";
import type { ResourceOpenTarget } from "./resourceRow";
import {
	type ResourcePreview,
	ResourcePreviewCard,
	type ResourcePreviewDetail,
} from "./rowPreview";

const NOW = 10 * 60_000;
const RESTING_FEEDBACK = /[\s"](?:text|bg|border)-feedback-(?:error|success)/;
const command: BackgroundCommandSummary = {
	id: "dev",
	sessionId: "chat",
	name: "dev",
	command: "bun run dev --host 127.0.0.1 --port 5173",
	status: "running",
	startedAt: NOW - 2 * 60_000,
};
const failed: BackgroundCommandSummary = {
	...command,
	id: "lint",
	name: "lint",
	command: "bun run lint",
	status: "completed",
	exitCode: 1,
	startedAt: NOW - 60_000,
	finishedAt: NOW - 28_000,
};
const worker: SubagentResourceSummary = {
	childSessionId: "worker",
	parentSessionId: "chat",
	roleName: "worker",
	task: "Implement the live island in Composer",
	status: "running",
	createdAt: new Date(NOW - 3 * 60_000).toISOString(),
};
const linear: McpServerResourceSummary = {
	name: "linear",
	state: "connected",
	toolCount: 12,
	transport: "stdio",
};

const card = (subject: ResourceDetailSubject, detail: ResourcePreviewDetail | null) =>
	renderToStaticMarkup(<ResourcePreviewCard subject={subject} detail={detail} now={NOW} />);
const text = (html: string) =>
	html
		.replace(/<[^>]*>/g, " ")
		.replace(/&#x27;/g, "'")
		.replace(/\s+/g, " ");

test("a command preview shows the full command and the last five output lines, a skeleton while loading, and says when output is gone", () => {
	const output = Array.from({ length: 8 }, (_, line) => `line ${line + 1}`).join("\n");
	const shown = card(
		{ kind: "command", summary: command },
		{
			kind: "command",
			result: { available: true, command, output: { text: `${output}\n\n`, truncated: false } },
			error: null,
		},
	);
	expect(text(shown)).toContain("bun run dev --host 127.0.0.1 --port 5173");
	expect(text(shown)).toContain("line 4 line 5 line 6 line 7 line 8");
	expect(text(shown)).not.toContain("line 3");
	expect(text(shown)).toContain("Running");
	expect(text(shown)).toContain("preview tab");
	expect(card({ kind: "command", summary: command }, null)).toContain("Loading");
	expect(
		text(
			card({ kind: "command", summary: command }, { kind: "command", result: null, error: "x" }),
		),
	).toContain("Couldn't read the output.");
	expect(
		text(
			card(
				{ kind: "command", summary: command },
				{ kind: "command", result: { available: false }, error: null },
			),
		),
	).not.toContain("line 1");
	const fail = card(
		{ kind: "command", summary: failed },
		{
			kind: "command",
			result: { available: true, command: failed, output: { text: "2 errors", truncated: false } },
			error: null,
		},
	);
	expect(text(fail)).toContain("Failed · exit 1");
	expect(fail).not.toMatch(RESTING_FEEDBACK);
});

test("a serving command's preview leads with its addresses as text, saying which one stopped answering", () => {
	const ports = [
		{ port: 5173, url: "http://localhost:5173/", listening: true },
		{ port: 6006, url: "http://localhost:6006/", listening: false },
	];
	const shown = card({ kind: "command", summary: { ...command, ports } }, null);
	expect(text(shown)).toMatch(
		/http:\/\/localhost:5173\/ http:\/\/localhost:6006\/ — not responding bun run dev --host/,
	);
	expect(shown).toMatch(
		/<li data-port="5173" data-listening="true" class="[^"]*text-feedback-info">http:\/\/localhost:5173\/<\/li>/,
	);
	expect(shown).toMatch(
		/<li data-port="6006" data-listening="false" class="[^"]*text-text-subtle">/,
	);
	expect(shown).not.toMatch(/<a |<button/);
	expect(shown).not.toMatch(RESTING_FEEDBACK);
	expect(card({ kind: "command", summary: command }, null)).not.toContain("resource-preview-ports");
	expect(card({ kind: "command", summary: { ...failed, ports } }, null)).not.toContain(
		"resource-preview-ports",
	);
});

test("a subagent preview shows the task, its latest step and message while live, and its report once settled", () => {
	const live = text(
		card(
			{ kind: "subagent", summary: worker },
			{
				kind: "subagent",
				glimpse: { now: "edit · apps/web/src/chat/Composer.tsx", message: "Restyling the shell." },
				error: null,
			},
		),
	);
	expect(live).toContain("Implement the live island in Composer");
	expect(live).toContain("Now edit · apps/web/src/chat/Composer.tsx");
	expect(live).toContain("Last message Restyling the shell.");
	const settled = text(
		card(
			{ kind: "subagent", summary: { ...worker, status: "completed", durationMs: 60_000 } },
			{ kind: "subagent", glimpse: { now: "read · a.ts", message: "Looks good." }, error: null },
		),
	);
	expect(settled).toContain("Last message Looks good.");
	expect(settled).not.toContain("Report");
	expect(settled).not.toContain("Now");
	expect(
		text(
			card({ kind: "subagent", summary: worker }, { kind: "subagent", glimpse: null, error: "x" }),
		),
	).toContain("Couldn't read the transcript.");
});

test("an MCP preview lists the chat's last three calls in grey, explains an attention state, and says when there were none", () => {
	const calls = card(
		{ kind: "mcp", server: linear },
		{
			kind: "mcp",
			total: 4,
			failed: 1,
			calls: [
				{
					id: "a",
					at: NOW,
					tool: "update_issue",
					args: 'id="TR-1"',
					status: "error",
					error: "403",
				},
				{ id: "b", at: NOW, tool: "get_issue", args: 'id="TR-1"', status: "done", error: null },
				{ id: "c", at: NOW, tool: "list_issues", args: "", status: "done", error: null },
				{ id: "d", at: NOW, tool: "hidden_fourth", args: "", status: "done", error: null },
			],
		},
	);
	expect(text(calls)).toContain("4 calls in this chat");
	expect(text(calls)).toContain("update_issue");
	expect(text(calls)).toContain("403");
	expect(text(calls)).not.toContain("hidden_fourth");
	expect(text(calls)).toContain("stdio · 12 tools");
	expect(calls).not.toMatch(RESTING_FEEDBACK);
	const signIn = card({ kind: "mcp", server: { ...linear, state: "needs-sign-in" } }, null);
	expect(text(signIn)).toContain("Sign in from Settings › MCP servers");
	expect(signIn).toContain("text-feedback-warning");
	expect(
		text(card({ kind: "mcp", server: linear }, { kind: "mcp", total: 0, failed: 0, calls: [] })),
	).toContain("No calls");
});

let restore: (() => void) | null = null;
beforeAll(() => {
	const { window } = parseHTML("<!doctype html><html><body></body></html>");
	const globals = globalThis as unknown as Record<string, unknown>;
	const saved = new Map<string, unknown>();
	for (const key of [
		"window",
		"document",
		"navigator",
		"HTMLElement",
		"Node",
		"getComputedStyle",
	]) {
		saved.set(key, globals[key]);
		globals[key] = (window as unknown as Record<string, unknown>)[key];
	}
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	restore = () => {
		for (const [key, value] of saved) globals[key] = value;
	};
});
afterAll(() => restore?.());

test("a roster row reports its preview target only while the preview is open, so the parent reads nothing for closed rows", async () => {
	const opened: Array<[ResourceOpenTarget, boolean]> = [];
	const preview: ResourcePreview = {
		target: null,
		detail: null,
		onOpenChange: (target, open) => opened.push([target, open]),
	};
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<TooltipProvider>
				<ResourcesRoster
					commands={[command]}
					childCommands={[]}
					subagents={[]}
					finishedCommands={[]}
					finishedSubagents={[]}
					history={{
						commands: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
						subagents: { done: 0, failed: 0, stopped: 0, interrupted: 0 },
					}}
					expanded={{}}
					onExpandedChange={() => {}}
					sections={{}}
					onSectionChange={() => {}}
					nodes={{}}
					onNodeChange={() => {}}
					now={NOW}
					authoritative
					loading={false}
					staleness={null}
					error={null}
					actions={{}}
					selectedId={null}
					onSelect={() => {}}
					onOpen={() => {}}
					onRetry={() => {}}
					onStopCommand={() => {}}
					onStopSubagent={() => {}}
					onStopAll={() => {}}
					preview={preview}
				/>
			</TooltipProvider>,
		);
	});
	expect(opened).toEqual([]);
	await act(async () => root.unmount());
	host.remove();
});
