import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { Workspace } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { turnTimeLabel } from "@/lib";
import { EMPTY_RUNTIME, useAppStore } from "@/store";
import { McpServerDetail, McpServerDetailView } from "./McpServerDetail";
import { mcpServerCalls } from "./mcpServerCalls";
import "./tools/mcp/register";
import type { ChatTurn } from "./types";

const EARLIER = Date.UTC(2026, 10, 12, 9, 30);
const LATER = Date.UTC(2026, 10, 12, 9, 45);

const turns = [
	{ kind: "user", id: "u1", message: { role: "user", content: "Look it up", timestamp: 1 } },
	{
		kind: "assistant",
		id: "a1",
		streaming: false,
		message: {
			role: "assistant",
			stopReason: "toolUse",
			timestamp: EARLIER,
			content: [
				{ type: "text", text: "Searching the tracker." },
				{ type: "toolCall", id: "c1", name: "mcp__github__search_issues", arguments: { q: "bug" } },
				{ type: "toolCall", id: "c2", name: "mcp__docs__lookup", arguments: {} },
			],
		},
	},
	{
		kind: "assistant",
		id: "a2",
		streaming: false,
		message: {
			role: "assistant",
			stopReason: "toolUse",
			timestamp: LATER,
			content: [
				{ type: "toolCall", id: "c3", name: "mcp__github__get_pull", arguments: { number: 7 } },
				{
					type: "toolCall",
					id: "c4",
					name: "read_mcp_resource",
					arguments: { server: "github", uri: "repo://x" },
				},
				{ type: "toolCall", id: "c5", name: "mcp__github__search_issues", arguments: { q: "ux" } },
			],
		},
	},
] as unknown as ChatTurn[];

const results = {
	c1: {
		status: "done" as const,
		raw: { content: [], details: { server: "github", tool: "search_issues" } },
	},
	c3: {
		status: "error" as const,
		raw: {
			content: [{ type: "text", text: "\n403 Forbidden\nThe token lacks repo scope." }],
			details: {},
		},
	},
	c4: {
		status: "done" as const,
		raw: { content: [], details: { server: "github", tool: "read_mcp_resource" } },
	},
};

const SERVERS = ["github", "docs", "linear"];
const githubCalls = mcpServerCalls(turns, results, "github", SERVERS);
const time = (at: number) => turnTimeLabel(currentTranslator(), at);
const text = (html: string) => html.replace(/<[^>]+>/g, "");
const noop = () => {};

function view(props: Partial<Parameters<typeof McpServerDetailView>[0]> = {}): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<McpServerDetailView
				status={undefined}
				calls={githubCalls}
				toolCount={12}
				onShowInChat={noop}
				{...props}
			/>
		</TooltipProvider>,
	);
}

function callRows(html: string): Element[] {
	const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
	return [...document.querySelectorAll('[data-testid="resource-mcp-call"]')];
}

test("the summary counts this chat's calls, failures and the server tools it used", () => {
	const html = view();
	const summary = html.match(/data-testid="mcp-calls-summary"[^>]*>(.*?)<\/p>/)?.[1] ?? "";
	expect(text(summary)).toBe("4 calls in this chat1 failed2 of 12 tools used");
	expect(summary).toMatch(/<span class="[^"]*tabular-nums[^"]*">4<\/span>/);
	expect(text(view({ toolCount: undefined }))).toContain("2 tools used");
	expect(text(view({ toolCount: undefined }))).not.toContain(" of ");
	expect(text(view({ calls: githubCalls.slice(3), toolCount: 1 }))).toContain(
		"1 call in this chat0 failed1 of 1 tool used",
	);
});

test("each call row shows its time, tool, arguments and result, newest first", () => {
	const html = view({
		status: {
			name: "github",
			state: "failed",
			detail: "connection refused",
			updatedAt: Date.UTC(2026, 10, 12, 9, 31),
		},
	});
	expect(html).toContain('data-testid="resource-mcp-status"');
	expect(html).toContain("connection refused");
	expect(text(html)).toContain("TimeToolArgumentsResult");
	const ids = [...html.matchAll(/data-tool-call-id="([^"]+)"/g)].map((match) => match[1]);
	expect(ids).toEqual(["c5", "c4", "c3", "c1"]);
	const rows = callRows(html);
	const [running, resource, failed, done] = rows.map((row) => row.textContent);
	expect(running).toBe(`${time(LATER)}search_issuesq="ux"RunningShow in chat`);
	expect(resource).toBe(
		`${time(LATER)}read_mcp_resourceserver="github" uri="repo://x"DoneShow in chat`,
	);
	expect(failed).toBe(`${time(LATER)}get_pullnumber=7Failed403 ForbiddenShow in chat`);
	expect(done).toBe(`${time(EARLIER)}search_issuesq="bug"DoneShow in chat`);
	expect(rows[2]?.getAttribute("data-status")).toBe("error");
	const error = rows[2]?.querySelector('[data-testid="resource-mcp-call-result"]');
	expect(error?.getAttribute("class")).toContain("text-feedback-error");
	expect(error?.querySelector("[title]")?.getAttribute("title")).toBe("403 Forbidden");
	expect(html).toContain('aria-label="Show in chat: get_pull at ');
	expect(html).toContain('aria-expanded="false"');
	expect(html).toContain("Calls come from this chat&#x27;s transcript.");
});

test("a server this chat never called says so, still names the source and omits an absent status", () => {
	const html = view({ calls: mcpServerCalls(turns, results, "linear", SERVERS) });
	expect(html).not.toContain('data-testid="resource-mcp-status"');
	expect(html).not.toContain('data-testid="mcp-calls-summary"');
	expect(html).not.toContain('data-testid="resource-mcp-call"');
	expect(html).toContain("No calls to this server in this chat yet.");
	expect(html).toContain("Calls come from this chat&#x27;s transcript.");
});

describe("the mounted detail", () => {
	type ReactGlobals = {
		IS_REACT_ACT_ENVIRONMENT?: boolean | undefined;
		window?: unknown;
		document?: unknown;
	};
	const globals = globalThis as ReactGlobals;
	const saved = {
		act: globals.IS_REACT_ACT_ENVIRONMENT,
		window: globals.window,
		document: globals.document,
	};
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	const workspace = { id: "w-mcp", projectId: "p-mcp", name: "mcp" } as Workspace;

	const outputReads: unknown[] = [];
	let actualTransport: Record<string, unknown> = {};

	beforeAll(async () => {
		globals.IS_REACT_ACT_ENVIRONMENT = true;
		globals.window = dom.window;
		globals.document = dom.document;
		actualTransport = { ...(await import("../transport")) };
		mock.module("../transport", () => ({
			...actualTransport,
			hostUrl: (path: string) => `http://host.test${path}`,
			getTransport: () => ({
				request: (method: string, params: unknown) => {
					outputReads.push({ method, params });
					return new Promise(() => {});
				},
			}),
		}));
	});
	beforeEach(() => useAppStore.setState(useAppStore.getInitialState(), true));
	afterAll(() => {
		globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
		globals.window = saved.window;
		globals.document = saved.document;
		useAppStore.setState(useAppStore.getInitialState(), true);
		mock.module("../transport", () => actualTransport);
	});

	const click = (target: Element | null | undefined) =>
		act(async () => {
			if (!target) throw new Error("no target");
			target.dispatchEvent(new dom.Event("click", { bubbles: true, cancelable: true }));
		});

	test("a row expands into the transcript's card and Show in chat asks the chat to reveal that call", async () => {
		useAppStore.setState({
			activeWorkspaceId: workspace.id,
			workspaces: { [workspace.projectId]: [workspace] },
			removedWorkspaceIds: {},
			deletedSessionsByWorkspace: {},
			chatLocationRequest: null,
			sessions: {
				"s-mcp": {
					...EMPTY_RUNTIME,
					turns,
					toolResults: results,
					turnIdByMessageIndex: ["u1", "a1", null, "a2"],
				},
			},
		});
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<McpServerDetail
						workspaceId={workspace.id}
						sessionId="s-mcp"
						server="github"
						servers={SERVERS}
						toolCount={12}
					/>
				</TooltipProvider>,
			),
		);
		const row = (id: string) => container.querySelector(`[data-tool-call-id="${id}"]`);

		await click(row("c3")?.querySelector('[data-testid="resource-mcp-call-toggle"]'));
		expect(row("c3")?.getAttribute("data-expanded")).toBe("true");
		expect(row("c3")?.textContent).toContain("The token lacks repo scope.");
		expect(row("c1")?.getAttribute("data-expanded")).toBe("false");

		await click(row("c1")?.querySelector('[data-testid="mcp-call-show-in-chat"]'));
		expect(useAppStore.getState().chatLocationRequest).toMatchObject({
			workspaceId: workspace.id,
			projectId: workspace.projectId,
			sessionId: "s-mcp",
			messageIndex: 1,
			anchorText: "Searching the tracker.",
			toolCallId: "c1",
		});

		await click(row("c3")?.querySelector('[data-testid="mcp-call-show-in-chat"]'));
		expect(useAppStore.getState().chatLocationRequest).toMatchObject({
			messageIndex: 3,
			anchorText: "",
			toolCallId: "c3",
		});
		await act(async () => root.unmount());
	});

	test("an expanded call loads its host-backed image and offers Full output, as in the transcript", async () => {
		const ref = `/images/s-media/${"a".repeat(64)}`;
		useAppStore.setState({
			sessions: {
				"s-media": {
					...EMPTY_RUNTIME,
					turns: [
						{
							kind: "assistant",
							id: "m1",
							streaming: false,
							message: {
								role: "assistant",
								stopReason: "toolUse",
								timestamp: LATER,
								content: [
									{ type: "toolCall", id: "shot", name: "mcp__github__screenshot", arguments: {} },
								],
							},
						},
					] as unknown as ChatTurn[],
					toolResults: {
						shot: {
							status: "done",
							raw: {
								content: [
									{ type: "text", text: "Saved the page." },
									{ type: "image", mimeType: "image/png", ref },
								],
								details: {
									server: "github",
									tool: "screenshot",
									fullOutputPath: "/tmp/pi-mcp-shot.txt",
								},
							},
						},
					},
				},
			},
		});
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<McpServerDetail
						workspaceId={workspace.id}
						sessionId="s-media"
						server="github"
						servers={SERVERS}
						toolCount={12}
					/>
				</TooltipProvider>,
			),
		);
		const call = container.querySelector('[data-tool-call-id="shot"]');
		await click(call?.querySelector('[data-testid="resource-mcp-call-toggle"]'));

		expect(
			call?.querySelector('[data-testid="tool-result-image-thumbnail"]')?.getAttribute("src"),
		).toBe(`http://host.test${ref}`);
		const fullOutput = call?.querySelector('[data-testid="mcp-full-output"]');
		expect(fullOutput?.textContent).toBe("Full output");
		await click(fullOutput);
		expect(outputReads).toEqual([
			{
				method: "mcp.readOutput",
				params: { workspaceId: workspace.id, sessionId: "s-media", toolCallId: "shot" },
			},
		]);
		await act(async () => root.unmount());
	});

	test("an expanded call opens its output from showStepDetails while its history row stays local", async () => {
		const longText = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
		useAppStore.setState({
			showStepDetails: true,
			sessions: {
				"s-steps": {
					...EMPTY_RUNTIME,
					turns: [
						{
							kind: "assistant",
							id: "m1",
							streaming: false,
							message: {
								role: "assistant",
								stopReason: "toolUse",
								timestamp: LATER,
								content: [{ type: "toolCall", id: "big", name: "mcp__github__big", arguments: {} }],
							},
						},
					] as unknown as ChatTurn[],
					toolResults: {
						big: {
							status: "done",
							raw: {
								content: [{ type: "text", text: longText }],
								details: { server: "github", tool: "big" },
							},
						},
					},
				},
			},
		});
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<McpServerDetail
						workspaceId={workspace.id}
						sessionId="s-steps"
						server="github"
						servers={SERVERS}
						toolCount={12}
					/>
				</TooltipProvider>,
			),
		);
		const call = container.querySelector('[data-tool-call-id="big"]');
		expect(call?.getAttribute("data-expanded")).toBe("false");
		await click(call?.querySelector('[data-testid="resource-mcp-call-toggle"]'));

		expect(call?.getAttribute("data-expanded")).toBe("true");
		expect(
			call?.querySelector('[data-testid="collapsible-toggle"]')?.getAttribute("aria-expanded"),
		).toBe("true");
		await act(async () => root.unmount());
	});
});
