import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
	type RemixiconComponentType,
	RiCheckboxCircleFill,
	RiCloseCircleFill,
	RiErrorWarningLine,
	RiIndeterminateCircleLine,
	RiLoader4Line,
	RiPlugLine,
	RiRobot2Line,
	RiShutDownLine,
	RiTerminalBoxLine,
	RiTimeLine,
} from "@remixicon/react";
import type {
	BackgroundCommandSummary,
	McpServerResourceSummary,
	SubagentResourceSummary,
} from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { parseHTML } from "linkedom";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import * as resources from "./index";
import { mcpResourceId, mcpRowActions } from "./mcpRow";
import { elapsedLabel, formatElapsed, resourceState, sortLive } from "./resourceRow";

const NOW = 10 * 60_000;
const renderRoster = (node: ReactNode) =>
	renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
const command: BackgroundCommandSummary = {
	id: "build",
	sessionId: "chat",
	name: "Build <script>",
	command: "echo '<img src=x onerror=bad()>'",
	status: "running",
	startedAt: NOW - 4 * 60_000,
};
const child: SubagentResourceSummary = {
	childSessionId: "child",
	parentSessionId: "chat",
	roleName: "scout",
	task: "<b>Inspect</b> the registry",
	status: "queued",
	createdAt: new Date(NOW - 30_000).toISOString(),
};
const noTally = { done: 0, failed: 0, stopped: 0, interrupted: 0 };
const rosterProps: ComponentProps<typeof resources.ResourcesRoster> = {
	commands: [],
	subagents: [],
	finishedCommands: [],
	finishedSubagents: [],
	history: { commands: noTally, subagents: noTally },
	expanded: {},
	onExpandedChange: () => {},
	sections: {},
	onSectionChange: () => {},
	now: NOW,
	authoritative: true,
	loading: false,
	staleness: null,
	error: null,
	actions: {},
	selectedId: null,
	onSelect: () => {},
	onOpen: () => {},
	onRetry: () => {},
	onStopCommand: () => {},
	onStopSubagent: () => {},
	onStopAll: () => {},
};
const cardProps: resources.ResourcesCardProps = {
	placement: "floating",
	pinned: false,
	highlight: null,
	commands: [],
	subagents: [],
	now: NOW,
	authoritative: true,
	actions: {},
	onOpen: () => {},
	onOpenAll: () => {},
	onTogglePin: () => {},
	onClose: () => {},
	onOpenMcpSettings: () => {},
	onStopCommand: () => {},
	onStopSubagent: () => {},
};
const renderCard = (overrides: Partial<resources.ResourcesCardProps>) =>
	renderRoster(<resources.ResourcesCard {...cardProps} {...overrides} />);
const openingTag = (html: string, testId: string) =>
	html.match(new RegExp(`<[^<>]*data-testid="${testId}"[^<>]*>`))?.[0] ?? "";
const columnHtml = (html: string, kind: string) => {
	const start = html.indexOf(`data-kind="${kind}"`);
	const next = html.indexOf('data-testid="resources-card-column"', start);
	return html.slice(start, next === -1 ? undefined : next);
};
const visibleText = (html: string) => html.replace(/<[^>]*>/g, " ");
const iconPath = (Icon: RemixiconComponentType) =>
	renderToStaticMarkup(<Icon />).match(/ d="([^"]+)"/)?.[1] ?? "missing";
const RESTING_FEEDBACK = /[\s"](?:text|bg|border)-feedback-(?:error|success)/;
const STATE_WORDS = /\b(?:Running|Working|Queued|Stopping|Done|Failed|Stopped|Interrupted)\b/;
const rowHtml = (html: string, id: string) => {
	const start = html.indexOf(`data-resource-id="${id}"`);
	const next = html.indexOf("data-resource-id=", start + 1);
	return html.slice(start, next === -1 ? undefined : next);
};

test("resource primitives keep their props-only import boundary", () => {
	for (const file of readdirSync(import.meta.dir).filter(
		(file) => /\.(ts|tsx)$/.test(file) && !file.includes(".test."),
	)) {
		const source = readFileSync(`${import.meta.dir}/${file}`, "utf8");
		for (const [, dependency] of source.matchAll(/from\s+["']([^"']+)["']/g)) {
			expect(dependency).toMatch(
				/^(?:@thinkrail\/contracts|@thinkrail\/locales(?:\/react)?$|react|@remixicon\/react|@thinkrail\/ui\/|@\/lib$|\.\/)/,
			);
		}
		expect(source).not.toMatch(
			/(?<![.\w])(?:store|transport)\b|xterm|dangerouslySetInnerHTML|Markdown/,
		);
	}
});

test("the row vocabulary collapses wire statuses into one live and three settled states, sorts live rows oldest-first and reports run time per kind", () => {
	const state = (overrides: Partial<BackgroundCommandSummary>) =>
		resourceState({ kind: "command", summary: { ...command, ...overrides } });
	expect(state({})).toBe("working");
	expect(state({ status: "stopping" })).toBe("stopping");
	expect(state({ status: "completed", exitCode: 0 })).toBe("done");
	expect(state({ status: "completed", exitCode: 2 })).toBe("failed");
	expect(state({ status: "error", exitCode: 1 })).toBe("failed");
	expect(state({ status: "stopped", exitCode: 130 })).toBe("stopped");
	const childState = (status: SubagentResourceSummary["status"]) =>
		resourceState({ kind: "subagent", summary: { ...child, status } });
	expect(childState("queued")).toBe("queued");
	expect(childState("running")).toBe("working");
	expect(childState("completed")).toBe("done");
	expect(childState("error")).toBe("failed");
	expect(childState("aborted")).toBe("stopped");
	expect(formatElapsed(currentTranslator(), 20_000)).toBe("<1 min");
	expect(formatElapsed(currentTranslator(), 4 * 60_000 + 5_000)).toBe("4 min");
	expect(formatElapsed(currentTranslator(), 125 * 60_000)).toBe("2 h 5 min");
	const elapsed = (resource: Parameters<typeof elapsedLabel>[1]) =>
		elapsedLabel(currentTranslator(), resource, NOW);
	expect(elapsed({ kind: "command", summary: command })).toBe("4 min");
	expect(
		elapsed({
			kind: "command",
			summary: { ...command, status: "completed", exitCode: 0, finishedAt: NOW - 60_000 },
		}),
	).toBe("3 min");
	expect(elapsed({ kind: "subagent", summary: child })).toBeNull();
	expect(elapsed({ kind: "subagent", summary: { ...child, status: "running" } })).toBe("<1 min");
	expect(
		elapsed({
			kind: "subagent",
			summary: { ...child, status: "completed", durationMs: 7 * 60_000 },
		}),
	).toBe("7 min");
	expect(elapsed({ kind: "subagent", summary: { ...child, status: "aborted" } })).toBeNull();
	const order = sortLive([
		{ kind: "subagent", summary: child },
		{ kind: "command", summary: { ...command, id: "late", startedAt: NOW - 1000 } },
		{
			kind: "command",
			summary: { ...command, id: "stopping", status: "stopping", startedAt: NOW - 3 * 60_000 },
		},
		{ kind: "command", summary: command },
	]).map((resource) => (resource.kind === "command" ? resource.summary.id : "child"));
	expect(order).toEqual(["build", "stopping", "child", "late"]);
});

test("ChatView mounts the bubbles and the card in both slots and reveals the Resources tool, also from ✓N, whose pane mounts the roster and watches MCP", () => {
	const chat = readFileSync(`${import.meta.dir}/../ChatView.tsx`, "utf8");
	expect(chat).toContain("<IslandBubbles");
	expect(chat).toContain("<DockedResourcesCard");
	expect(chat).toContain("<FloatingResourcesCard");
	expect(chat).toMatch(
		/const openResources = useCallback\(\(\) => \{\s*if \(onOpenResources\) onOpenResources\(\);\s*else useAppStore\.getState\(\)\.requestToolView\(workspaceId, "resources"\)/,
	);
	expect(chat).toContain("onOpenFinished={openResources}");
	expect(chat).toContain("revealTool: openResources");
	expect(chat).not.toMatch(/ResourcesRoster|inert=|watchMcpWorkspace|StopAllSubagentsDialog/);
	const transcript = readFileSync(`${import.meta.dir}/../ChatTranscript.tsx`, "utf8");
	expect(transcript).not.toMatch(/inert=|inspectorOpen|resourcesOverlay/);
	const pane = readFileSync(`${import.meta.dir}/../ResourcesRailPane.tsx`, "utf8");
	expect(pane).toContain("<ResourcesRoster");
	expect(pane).toContain("watchMcpWorkspace(workspaceId)");
});

test("the card shows Commands, Subagents and MCP columns of one-line live rows on a shared grid, with escaped text, and the tools in the column-header row", () => {
	const html = renderCard({
		commands: [
			{ ...command, id: "stopping", status: "stopping", startedAt: NOW - 6 * 60_000 },
			command,
		],
		subagents: [child],
		mcpServers: [{ name: "figma", state: "needs-sign-in", transport: "http" }],
		highlight: "subagent",
	});
	expect(html).toContain('data-testid="resources-card"');
	expect(html).toContain('data-placement="floating"');
	expect(html).toContain('data-pinned="false"');
	expect(
		[...html.matchAll(/data-testid="resources-card-column" data-kind="(\w+)"/g)].map(
			(match) => match[1],
		),
	).toEqual(["subagent", "command", "mcp"]);
	expect(html).toContain("@[900px]:grid-cols-3");
	expect(html).toMatch(/data-kind="subagent" data-highlighted="true"/);
	expect(html).toMatch(/data-kind="command" data-highlighted="false"/);
	expect(openingTag(html, 'resources-card-column" data-kind="subagent')).toContain(
		"before:bg-border-default",
	);
	for (const kind of ["command", "subagent", "mcp"])
		expect(openingTag(html, `resources-card-column" data-kind="${kind}`)).not.toContain(
			"bg-control-bg-selected",
		);
	expect(columnHtml(html, "subagent")).toMatch(/<h3 class="[^"]*text-text-default/);
	expect(columnHtml(html, "command")).toMatch(/<h3 class="[^"]*text-text-subtle/);
	expect(html).not.toMatch(/primary-subtle|before:bg-primary/);
	expect(html.indexOf('data-resource-id="stopping"')).toBeLessThan(
		html.indexOf('data-resource-id="build"'),
	);
	expect(html).toMatch(/data-testid="resource-inspect"[^>]*>[\s\S]*?Build &lt;script&gt;/);
	expect(columnHtml(html, "command")).toContain(
		'<ul class="grid grid-cols-[auto_fit-content(45%)_minmax(0,1fr)_auto] gap-x-8 px-4">',
	);
	expect(rowHtml(html, "build")).toMatch(
		/^data-resource-id="build"[^>]*class="col-span-full grid grid-cols-subgrid group h-panel-row /,
	);
	expect(rowHtml(html, "build")).toMatch(
		/data-testid="resource-inspect"[^>]*class="col-span-full grid grid-cols-subgrid /,
	);
	expect(rowHtml(html, "build")).toContain(
		'aria-label="Build &lt;script&gt;: echo &#x27;&lt;img src=x onerror=bad()&gt;&#x27;, Running, 4 min"',
	);
	expect(rowHtml(html, "build")).toMatch(/<span class="[^"]*text-primary[^"]*">4 min<\/span>/);
	expect(rowHtml(html, "stopping")).toContain(', Stopping…, 6 min"');
	expect(rowHtml(html, "child")).toContain(
		'aria-label="scout: &lt;b&gt;Inspect&lt;/b&gt; the registry, Queued"',
	);
	expect(visibleText(columnHtml(html, "command"))).not.toMatch(STATE_WORDS);
	expect(visibleText(columnHtml(html, "subagent"))).not.toMatch(STATE_WORDS);
	expect(html).not.toMatch(RESTING_FEEDBACK);
	expect(html).toMatch(/data-testid="resource-stop"[^>]*disabled/);
	expect(html).not.toContain("<img");
	expect(html).not.toContain("<b>");
	expect(columnHtml(html, "mcp")).toContain('data-name="figma"');
	expect(html.match(/data-testid="resources-card-open-all"/g)).toHaveLength(1);
	expect(html.match(/data-testid="resources-card-pin"/g)).toHaveLength(1);
	expect(openingTag(html, "resources-card-pin")).toContain('aria-pressed="false"');
	expect(html).toContain('data-testid="resources-card-close"');
	expect(html).not.toContain("resources-card-stop-all");

	const twoColumns = renderCard({ commands: [command], subagents: [child] });
	expect(twoColumns.match(/data-testid="resources-card-column"/g)).toHaveLength(2);
	expect(twoColumns).toContain("@[560px]:grid-cols-2");

	const alone = renderCard({ subagents: [child], highlight: "subagent" });
	expect(openingTag(alone, 'resources-card-column" data-kind="subagent')).not.toContain(
		"before:bg-border-default",
	);

	const docked = renderCard({ commands: [command], placement: "docked", pinned: true });
	expect(docked).toContain('data-placement="docked"');
	expect(openingTag(docked, "resources-card-pin")).toContain('aria-pressed="true"');
	expect(docked).not.toContain('data-testid="resources-card-close"');

	const stale = (staleness: "disconnected" | "refreshFailed" | "unavailable" | "refreshing") =>
		renderCard({ commands: [command], authoritative: false, staleness });
	expect(stale("disconnected")).toMatch(/data-testid="resource-stop"[^>]*disabled/);
	expect(stale("disconnected")).toMatch(/data-staleness="disconnected"[^>]*>[\s\S]*?reconnecting/);
	expect(stale("refreshFailed")).toContain("out of date");
	expect(stale("unavailable")).toContain("out of date");
	expect(stale("refreshing")).toContain("updating");
});

test("the card treats an invalid configuration as attention: listed, counted, never unused", () => {
	const html = renderCard({
		mcpServers: [
			{ name: "figma", state: "failed", transport: "http" },
			{ name: "broken", state: "invalid-config", transport: "stdio" },
			{ name: "linear", state: "connected", toolCount: 3, transport: "stdio" },
		],
		mcpUsage: {},
	});
	const mcp = columnHtml(html, "mcp");
	expect(mcp).toContain('data-name="figma"');
	expect(mcp).toContain('data-name="broken"');
	expect(mcp).not.toContain('data-name="linear"');
	expect(visibleText(openingTag(html, "resources-card-unused") + mcp)).toContain("+1 unused");
});

test("an MCP server named like an object property reads no usage from a plain usage map", () => {
	const html = renderCard({
		mcpServers: [{ name: "constructor", state: "pending-approval", transport: "stdio" }],
		mcpUsage: {},
	});
	expect(columnHtml(html, "mcp")).toContain('data-name="constructor"');
	expect(visibleText(html)).not.toContain("NaN");
});

test("the card lists only live work — no +N done, no finished rows — kind icons head its columns, and the MCP column lists only servers that need attention", () => {
	const live = renderCard({
		commands: [command],
		subagents: [child],
		mcpServers: [{ name: "figma", state: "needs-sign-in", transport: "http" }],
	});
	expect(live).not.toContain("resources-card-done");
	expect(visibleText(live)).not.toContain("done");
	for (const [kind, Icon] of [
		["command", RiTerminalBoxLine],
		["subagent", RiRobot2Line],
		["mcp", RiPlugLine],
	] as const) {
		const header = columnHtml(live, kind).split("<h3")[0] ?? "";
		expect(header).toContain(iconPath(Icon));
	}

	const servers: McpServerResourceSummary[] = [
		{ name: "linear", state: "connected", toolCount: 4, transport: "stdio" },
		{ name: "figma", state: "needs-sign-in", transport: "http" },
		{ name: "idle", state: "connected", toolCount: 2, transport: "stdio" },
		{ name: "docs", state: "connected", toolCount: 1, transport: "stdio" },
	];
	const html = renderCard({
		mcpServers: servers,
		mcpUsage: { linear: { calls: 4, failed: 1, lastAt: NOW - 2 * 60_000 } },
	});
	const mcp = columnHtml(html, "mcp");
	expect(
		[...mcp.matchAll(/data-testid="resource-mcp" data-name="(\w+)"/g)].map((m) => m[1]),
	).toEqual(["figma"]);
	expect(mcp).toContain("Needs sign-in");
	expect(mcp).toMatch(/data-testid="resources-card-unused"[^>]*>\+2 unused/);
	expect(mcp).toMatch(/MCP servers<\/h3><span[^>]*>1</);
	expect(mcp).toContain(iconPath(RiErrorWarningLine));
	expect(mcp).toMatch(/text-feedback-warning[^"]*">Needs sign-in</);
	expect(mcp).not.toMatch(RESTING_FEEDBACK);
	expect(html.match(/data-testid="resources-card-column"/g)).toHaveLength(1);
	expect(html).toContain('class="grid grid-cols-1"');
});

test("the card shows only the columns with something running or needing attention, and nothing at all when all is quiet", () => {
	const quietServers: McpServerResourceSummary[] = [
		{ name: "linear", state: "connected", toolCount: 4, transport: "stdio" },
	];
	const commandsOnly = renderCard({
		commands: [command],
		mcpServers: quietServers,
		mcpUsage: { linear: { calls: 4, failed: 1, lastAt: NOW } },
	});
	expect(
		[...commandsOnly.matchAll(/data-testid="resources-card-column" data-kind="(\w+)"/g)].map(
			(match) => match[1],
		),
	).toEqual(["command"]);
	expect(commandsOnly.match(/data-testid="resources-card-open-all"/g)).toHaveLength(1);
	expect(commandsOnly).not.toContain("Nothing running");
	expect(renderCard({ subagents: [child] })).toMatch(
		/data-testid="resources-card-column" data-kind="subagent"/,
	);
	expect(renderCard({ mcpServers: quietServers })).toBe("");
});

test("the roster renders a listbox of one-line options whose accessible names carry the activity, selects nothing on its own, and keeps Stop beside the option", () => {
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			subagents={[child]}
			finishedCommands={[
				{ ...command, id: "finished", status: "completed", finishedAt: NOW - 60_000, exitCode: 1 },
			]}
			finishedSubagents={[
				{
					...child,
					childSessionId: "child-done",
					status: "aborted",
					abortReason: "Stopped by user",
				},
			]}
			expanded={{ command: true, subagent: true }}
		/>,
	);
	expect(html).toContain('data-testid="resources-roster"');
	expect(html).toContain('role="listbox"');
	expect(html.indexOf('data-testid="resources-subagents"')).toBeLessThan(
		html.indexOf('data-testid="resources-commands"'),
	);
	expect(html).not.toContain('data-testid="resources-finished"');
	expect(html).toContain("1 active · 1 finished");
	expect(html).not.toContain('data-selected="true"');
	expect(html).not.toContain('aria-selected="true"');
	expect(html).toContain(
		'aria-label="Build &lt;script&gt;: echo &#x27;&lt;img src=x onerror=bad()&gt;&#x27;, Running, 4 min"',
	);
	expect(html).toContain('aria-label="scout: &lt;b&gt;Inspect&lt;/b&gt; the registry, Queued"');
	expect(html).toMatch(/aria-label="Build &lt;script&gt;: [^"]*, Failed, 3 min"/);
	expect(html.match(/&lt;b&gt;Inspect&lt;\/b&gt; the registry/g)?.length).toBeGreaterThanOrEqual(2);
	const options = html.match(/<div role="option"[^>]*>(?:(?!<\/div>)[\s\S])*<\/div>/g) ?? [];
	expect(options.length).toBe(4);
	for (const option of options) {
		expect(option).not.toContain("resource-stop");
		expect(visibleText(option)).not.toMatch(STATE_WORDS);
		expect(option).not.toMatch(RESTING_FEEDBACK);
	}
	const build = options.find((option) => option.includes(">Build &lt;script&gt;<")) ?? "";
	expect(build).toMatch(/>Build &lt;script&gt;<\/span><span [^>]*title="echo [^"]*">echo/);
	expect(build).toMatch(
		/title="echo [^"]*">[^<]*<\/span><span class="[^"]*text-primary[^"]*">4 min<\/span><\/div>/,
	);
	expect(rowHtml(html, "finished")).toMatch(
		/<span class="[^"]*text-text-subtle[^"]*">3 min<\/span><span class="whitespace-nowrap text-text-subtle tr-code-text-small">exit 1<\/span>/,
	);
	expect(html).not.toMatch(/border-feedback-(?:error|success)-muted/);
	expect(html.match(/data-testid="resource-stop"/g)?.length).toBe(2);
	expect(html).not.toContain('data-testid="resource-detail-stop"');
	expect(html).toContain('aria-label="Stop all subagents"');
	expect(html).toContain('data-state="failed"');
	expect(html).toContain('data-state="stopped"');
	expect(html).toContain("2 active");
	expect(html).not.toContain("<img");
	expect(html).not.toContain("<b>");
});

test("the roster's chip beside the chat title says the chat works, counts live work, and reads idle only when both are quiet", () => {
	const chip = (overrides: Partial<ComponentProps<typeof resources.ResourcesRoster>>) => {
		const html = renderRoster(
			<resources.ResourcesRoster {...rosterProps} scope="Chat" {...overrides} />,
		);
		const match = html.match(
			/data-testid="resources-summary"[^>]*>([\s\S]*?)<span class="flex-1">/,
		);
		return visibleText(match?.[1] ?? "")
			.replace(/\s+/g, " ")
			.trim();
	};
	expect(chip({ working: true })).toContain("working");
	expect(chip({ working: true })).not.toContain("active");
	expect(chip({ working: true, commands: [command] })).toContain("working · 1 active");
	expect(chip({ working: false, commands: [command] })).toContain("1 active");
	expect(chip({ working: false, commands: [command] })).not.toContain("working");
	expect(chip({ working: false })).toContain("idle");
	expect(chip({})).toContain("idle");
});

test("list rows show state by icon shape — a primary pulse only while working, grey glyphs otherwise — on the roster's shared grid under kind-headed sections", () => {
	const finished = (id: string, overrides: Partial<BackgroundCommandSummary>) => ({
		...command,
		id,
		finishedAt: NOW - 60_000,
		...overrides,
	});
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command, { ...command, id: "stopping", status: "stopping" }]}
			subagents={[child]}
			finishedCommands={[
				finished("done", { status: "completed", exitCode: 0 }),
				finished("failed", { status: "completed", exitCode: 1 }),
				finished("stopped", { status: "stopped", exitCode: 130 }),
				finished("cut", { status: "stopped", interrupted: true }),
			]}
			expanded={{ command: true }}
		/>,
	);
	expect(html).toContain(
		'<div class="grid grid-cols-[auto_fit-content(34%)_minmax(0,1fr)_auto_auto] gap-x-8">',
	);
	expect(html).toMatch(
		/data-testid="resources-commands" data-open="true" data-focus-list="resources:command" aria-label="Commands" class="col-span-full grid grid-cols-subgrid/,
	);
	expect(rowHtml(html, "done")).toMatch(
		/^data-resource-id="done"[^>]*class="col-span-full grid grid-cols-subgrid /,
	);
	expect(rowHtml(html, "done")).toMatch(
		/role="option"[^>]*class="col-span-full grid grid-cols-subgrid /,
	);
	expect(openingTag(html, "resources-fold")).not.toMatch(/\bborder\b/);
	const glyph = (Icon: RemixiconComponentType) => iconPath(Icon);
	for (const [id, state, Icon] of [
		["stopping", "stopping", RiLoader4Line],
		["done", "done", RiCheckboxCircleFill],
		["failed", "failed", RiCloseCircleFill],
		["stopped", "stopped", RiIndeterminateCircleLine],
		["cut", "interrupted", RiShutDownLine],
		["child", "queued", RiTimeLine],
	] as const) {
		const row = rowHtml(html, id);
		expect(row).toContain(`data-state="${state}"`);
		expect(row).toMatch(
			new RegExp(`class="remixicon size-14 text-text-subtle[^"]*"><path d="${glyph(Icon)}"`),
		);
		expect(row).not.toContain("bg-primary");
		expect(row).not.toMatch(/<span class="[^"]*text-primary/);
	}
	expect(rowHtml(html, "build")).toContain(
		'<span class="size-6 rounded-full bg-primary motion-safe:animate-working"></span>',
	);
	expect(rowHtml(html, "failed")).toContain(">exit 1<");
	expect(rowHtml(html, "stopped")).toContain(">exit 130<");
	expect(rowHtml(html, "done")).not.toContain("exit 0");
	const subagents = html.slice(
		html.indexOf('data-testid="resources-subagents"'),
		html.indexOf('data-testid="resources-commands"'),
	);
	expect(subagents.split('role="none"')[0]).toContain(glyph(RiRobot2Line));
	expect(
		html.slice(html.indexOf('data-testid="resources-commands"')).split('role="none"')[0],
	).toContain(glyph(RiTerminalBoxLine));
	expect(html).toMatch(/<span class="shrink-0 tr-text-emphasis">Subagents<\/span>/);
	expect(html).not.toContain("tr-text-eyebrow");
	expect(visibleText(html.slice(html.indexOf('data-testid="resources-commands"')))).not.toMatch(
		STATE_WORDS,
	);
	expect(html).toMatch(
		/<span data-testid="resources-summary" class="[^"]*text-text-default[^"]*"><span aria-hidden="true" class="size-6 rounded-full bg-primary motion-safe:animate-working"><\/span>3 active/,
	);
	expect(openingTag(html, "resources-summary")).not.toMatch(/\bborder\b|rounded-full/);
	const stopAll = openingTag(html, "resources-stop-all");
	expect(stopAll).not.toMatch(RESTING_FEEDBACK);
	expect(stopAll).toContain("enabled:hover:text-feedback-error");
});

test("the roster keeps the selected finished row, disables controls when stale, and surfaces failures with retry", () => {
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			finishedCommands={[{ ...command, id: "done", status: "completed", exitCode: 0 }]}
			selectedId="done"
			authoritative={false}
			staleness="disconnected"
			error="Read failed"
			actions={{ "command:build": { pending: false, error: "Stop failed" } }}
		/>,
	);
	expect(html).toMatch(/data-resource-id="done"[^>]*data-selected="true"/);
	expect(html).toContain("Snapshot is stale");
	expect(html).toContain("reconnecting");
	expect(html).not.toContain("retrying");
	const failed = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			authoritative={false}
			staleness="refreshFailed"
			error="Read failed"
		/>,
	);
	expect(failed).toMatch(/data-testid="resources-staleness" data-staleness="refreshFailed"/);
	expect(failed).toContain("out of date");
	expect(failed).not.toContain("reconnecting");
	expect(failed).not.toContain("Snapshot is stale");
	expect(failed).toContain("Couldn&#x27;t refresh resources — retrying.");
	expect(failed).toContain("Read failed");
	expect(failed).toContain('data-testid="resources-retry"');
	expect(failed).toMatch(/data-testid="resource-stop"[^>]*disabled/);
	const unavailable = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			authoritative={false}
			staleness="unavailable"
			error="worktree gone"
		/>,
	);
	expect(unavailable).toContain("out of date");
	expect(unavailable).toContain("Couldn&#x27;t refresh resources.");
	expect(unavailable).not.toContain("retrying");
	expect(unavailable).toContain('data-testid="resources-retry"');
	expect(html).toMatch(/data-testid="resource-stop"[^>]*disabled/);
	expect(html).toContain("Stop failed");
	expect(html).toContain("Read failed");
	expect(html).toContain('role="alert"');
	expect(html).toContain('data-testid="resources-retry"');
	expect(html).not.toContain('data-testid="resources-stop-all"');
	expect(html).toMatch(/aria-label="Build &lt;script&gt;: [^"]*, Done"/);
});

test("the roster groups work by kind and folds every finished row into one line, never hiding the selected row", () => {
	const finished = Array.from({ length: 8 }, (_, index) => ({
		...command,
		id: `done-${index}`,
		name: `done ${index}`,
		status: "completed" as const,
		exitCode: index === 6 ? 1 : 0,
		finishedAt: NOW - index * 60_000,
	}));
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			finishedCommands={finished}
			history={{
				commands: { done: 25, failed: 3, stopped: 1, interrupted: 1 },
				subagents: noTally,
			}}
			remaining={{ command: 22 }}
			selectedId="done-7"
			onLoadMore={() => {}}
			retained
		/>,
	);
	expect(html).toContain('data-testid="resources-commands"');
	expect(html).not.toContain('data-testid="resources-subagents"');
	expect(html).toContain("1 active · 30 finished");
	const shown = [...html.matchAll(/data-resource-id="([^"]+)"/g)].map((match) => match[1]);
	expect(shown).toEqual(["build", "done-7"]);
	expect(html).toMatch(/data-resource-id="done-7"[^>]*data-selected="true"/);
	expect(html).toMatch(/aria-label="done 7: [^"]*, Done, &lt;1 min"/);
	expect(html).not.toContain("data-fresh");
	expect(html).toMatch(
		/data-testid="resources-fold"[^>]*aria-expanded="false"[^>]*aria-label="29 more finished: 24 done, 3 failed, 2 stopped or interrupted"/,
	);
	expect(html).toContain("29 more finished");
	const unselected = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			finishedCommands={finished}
			history={{
				commands: { done: 25, failed: 3, stopped: 1, interrupted: 1 },
				subagents: noTally,
			}}
		/>,
	);
	expect([...unselected.matchAll(/data-resource-id="([^"]+)"/g)].map((match) => match[1])).toEqual([
		"build",
	]);
	expect(unselected).toMatch(
		/data-testid="resources-fold"[^>]*aria-label="30 finished: 25 done, 3 failed, 2 stopped or interrupted"/,
	);
	expect(html).not.toContain('data-testid="resources-show-more"');
	expect(html).toContain("History and logs are kept until this workspace is archived.");
});

test("expanded, the fold reveals the rest in order, offers the next page with what is left, and collapses back", () => {
	const finished = Array.from({ length: 8 }, (_, index) => ({
		...child,
		childSessionId: `child-${index}`,
		status: "completed" as const,
		finishedAt: NOW - index * 60_000,
	}));
	const withoutLoadMore = {
		...rosterProps,
		subagents: [child],
		finishedSubagents: finished,
		history: { commands: noTally, subagents: { ...noTally, done: 30 } },
		remaining: { subagent: 22 },
		expanded: { subagent: true },
		selectedId: "child-6",
	};
	const props = { ...withoutLoadMore, onLoadMore: () => {} };
	const html = renderRoster(<resources.ResourcesRoster {...props} />);
	const shown = [...html.matchAll(/data-resource-id="([^"]+)"/g)].map((match) => match[1]);
	expect(shown).toEqual(["child", ...finished.map((item) => item.childSessionId)]);
	expect(html.indexOf('data-testid="resources-fold"')).toBeLessThan(
		html.indexOf('data-resource-id="child-0"'),
	);
	expect(html).toMatch(/data-testid="resources-fold"[^>]*aria-expanded="true"/);
	expect(openingTag(html, "resources-fold")).toContain('tabindex="0"');
	expect(openingTag(html, "resources-fold")).toContain('data-focus-slot="resources-fold:subagent"');
	expect(openingTag(html, "resources-show-more")).toContain(
		'data-focus-slot="resources-show-more:subagent"',
	);
	expect(openingTag(html, "resources-collapse")).toContain(
		'data-focus-slot="resources-collapse:subagent"',
	);
	expect(html).toMatch(/data-testid="resources-show-more"[^>]*>Show 20 more · 22 left/);
	expect(html).toContain('data-testid="resources-collapse"');

	const loading = renderRoster(
		<resources.ResourcesRoster
			{...props}
			actions={{ "history:subagent": { pending: true, error: null } }}
		/>,
	);
	expect(loading).toMatch(/data-testid="resources-show-more"[^>]*disabled[^>]*>Loading…/);
	const failed = renderRoster(
		<resources.ResourcesRoster
			{...props}
			actions={{ "history:subagent": { pending: false, error: "History read failed" } }}
		/>,
	);
	expect(failed).toMatch(/role="alert"[^>]*>History read failed/);

	const older = renderRoster(<resources.ResourcesRoster {...withoutLoadMore} remaining={{}} />);
	expect(older).not.toContain('data-testid="resources-show-more"');
	expect(older).toContain('data-testid="resources-collapse"');
});

test("a section without live work collapses to its header but keeps the selected row, opens straight into its history, and a chat with no work says so once", () => {
	const finished = Array.from({ length: 7 }, (_, index) => ({
		...command,
		id: `run-${index}`,
		status: "completed" as const,
		exitCode: 0,
		finishedAt: NOW - index * 60_000,
	}));
	const html = renderRoster(
		<resources.ResourcesRoster {...rosterProps} finishedCommands={finished} selectedId="run-6" />,
	);
	expect(html).toMatch(/data-testid="resources-commands" data-open="false"/);
	expect(openingTag(html, "resources-section-toggle")).toContain('aria-expanded="false"');
	expect(openingTag(html, "resources-section-toggle")).toContain(
		'aria-label="Commands, 7 finished: 7 done, 0 failed, 0 stopped or interrupted"',
	);
	expect(openingTag(html, "resources-section-toggle")).toContain('tabindex="0"');
	const collapsedLive = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			finishedCommands={finished.slice(0, 1)}
			sections={{ command: { open: false, defaultOpen: true } }}
		/>,
	);
	expect(openingTag(collapsedLive, "resources-section-toggle")).toContain(
		'aria-label="Commands · 1 active, 1 finished: 1 done, 0 failed, 0 stopped or interrupted"',
	);
	expect(visibleText(html)).toMatch(/Commands\s+· 7 finished/);
	expect([...html.matchAll(/data-resource-id="([^"]+)"/g)].map((match) => match[1])).toEqual([
		"run-6",
	]);
	expect(html).toMatch(/data-resource-id="run-6"[^>]*data-selected="true"/);
	expect(html).not.toContain('data-testid="resources-fold"');

	const open = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			finishedCommands={finished}
			remaining={{ command: 3 }}
			onLoadMore={() => {}}
			sections={{ command: { open: true, defaultOpen: false } }}
		/>,
	);
	expect([...open.matchAll(/data-resource-id="([^"]+)"/g)].map((match) => match[1])).toEqual(
		finished.map((item) => item.id),
	);
	expect(open).not.toContain('data-testid="resources-fold"');
	expect(open).not.toContain('data-testid="resources-collapse"');
	expect(open).toMatch(/data-testid="resources-show-more"[^>]*>Show 3 more · 3 left/);

	const empty = renderRoster(<resources.ResourcesRoster {...rosterProps} />);
	expect(empty).toContain('data-testid="resources-empty"');
	expect(empty).toContain("Nothing has run in the background in this chat yet.");
	expect(empty).not.toContain('data-testid="resources-commands"');
	expect(empty).toContain("kept for this host session only");
});

test("an interrupted run reads Interrupted, never live, and its detail header says why", () => {
	const cut: BackgroundCommandSummary = {
		...command,
		id: "cut",
		status: "stopped",
		interrupted: true,
	};
	expect(resourceState({ kind: "command", summary: cut })).toBe("interrupted");
	expect(
		resourceState({
			kind: "subagent",
			summary: { ...child, status: "aborted", interrupted: true },
		}),
	).toBe("interrupted");
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			finishedCommands={[cut]}
			sections={{ command: { open: true, defaultOpen: false } }}
			history={{ commands: { ...noTally, interrupted: 1 }, subagents: noTally }}
		/>,
	);
	expect(html).toMatch(/data-resource-id="cut"[^>]*data-state="interrupted"/);
	expect(rowHtml(html, "cut")).toMatch(/aria-label="Build &lt;script&gt;: [^"]*, Interrupted"/);
	expect(rowHtml(html, "cut")).toContain(iconPath(RiShutDownLine));
	expect(html).not.toContain('data-testid="resource-stop"');
	const header = renderRoster(
		<resources.ResourceDetailHeader
			subject={{ kind: "command", summary: cut }}
			now={NOW}
			authoritative
			actions={{}}
		/>,
	);
	expect(header).toContain('data-testid="resource-detail-interrupted"');
	expect(header).not.toContain('data-testid="resource-detail-stop"');
});

test("the detail header shows a subagent's model through the parent's label and omits it when the host sent none", () => {
	const withModel = { ...child, model: "openai/gpt-6", thinkingLevel: "max" as const };
	const header = (
		summary: SubagentResourceSummary,
		label: (s: SubagentResourceSummary) => ReactNode,
	) =>
		renderRoster(
			<resources.ResourceDetailHeader
				subject={{ kind: "subagent", summary }}
				now={NOW}
				authoritative
				actions={{}}
				renderSubagentModel={label}
			/>,
		);
	const labelled = header(withModel, (summary) => (
		<span data-testid="label">{`${summary.model} @ ${summary.thinkingLevel}`}</span>
	));
	expect(labelled).toContain('data-testid="resource-detail-model"');
	expect(labelled).toContain(">Model<");
	expect(labelled).toContain("openai/gpt-6 @ max");

	const older = header(child, () => <span>never</span>);
	expect(older).not.toContain('data-testid="resource-detail-model"');
	expect(older).not.toContain("never");
});

test("the detail header stands alone for a tab: work rows with Stop and model, MCP servers with their actions", () => {
	const work = renderRoster(
		<resources.ResourceDetailHeader
			subject={{ kind: "subagent", summary: { ...child, model: "openai/gpt-6" } }}
			now={NOW}
			authoritative
			actions={{}}
			onStopSubagent={() => {}}
			renderSubagentModel={(summary) => <span>{summary.model}</span>}
		/>,
	);
	expect(work).toContain("scout");
	expect(work).toContain('data-testid="resource-detail-stop"');
	expect(work).toContain('data-testid="resource-detail-model"');
	expect(work).toContain("openai/gpt-6");
	const mcp = (onMcpReconnect?: () => void) =>
		renderRoster(
			<resources.ResourceDetailHeader
				subject={{ kind: "mcp", server: { name: "docs", state: "failed", transport: "http" } }}
				now={NOW}
				authoritative
				actions={{}}
				onMcpReconnect={onMcpReconnect}
			/>,
		);
	expect(mcp(() => {})).toMatch(/data-testid="resource-mcp-detail" data-name="docs"/);
	expect(mcp(() => {})).toContain('data-testid="resource-mcp-reconnect"');
	expect(mcp()).not.toContain('data-testid="resource-mcp-reconnect"');
});

test("command logs distinguish loading, empty, retry, permanent unavailability, stale and truncated plain text", () => {
	const log = (overrides: Partial<ComponentProps<typeof resources.CommandLogView>>) =>
		renderToStaticMarkup(
			<resources.CommandLogView
				result={null}
				error={null}
				stale={false}
				onRetry={() => {}}
				{...overrides}
			/>,
		);
	expect(log({})).toContain("Loading logs…");
	expect(log({ result: { available: false } })).toContain('data-testid="command-log-unavailable"');
	expect(log({ result: { available: false } })).toContain("retained only for recent work");
	expect(log({ result: { available: false }, retained: true })).toContain(
		"This command’s log is not available.",
	);
	expect(log({ result: { available: false }, retained: true, interrupted: true })).toContain(
		"The log wasn’t saved",
	);
	expect(log({ error: "Try again", stale: true })).toContain('role="alert"');
	expect(log({ error: "Try again" })).toContain('data-testid="resources-retry"');
	expect(log({ stale: true })).toContain("Logs are stale.");
	expect(
		log({ result: { available: true, command, output: { text: "", truncated: false } } }),
	).toContain("No output yet.");
	const html = log({
		result: {
			available: true,
			command,
			output: { text: "<script>bad()</script>\n**not markdown**\u001b[31m", truncated: true },
		},
	});
	expect(html).toContain("Output truncated");
	expect(html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
	expect(html).toContain("**not markdown**");
	expect(html).not.toContain("<script>");
	expect(html).not.toContain("<strong>");
});

test("the result row maps a completion to the shared states, teases the last output line and stays collapsed unless told", () => {
	const finished = {
		id: "bg-1",
		sessionId: "chat",
		name: "full e2e <b>",
		status: "completed" as const,
		startedAt: 0,
		finishedAt: 12 * 60_000 + 4_000,
		exitCode: 1,
		output: { text: "  1 failed\n\u001b[32m141 passed (12.1m)\u001b[39m\n\n", truncated: true },
	};
	const row = (overrides: Partial<ComponentProps<typeof resources.ResultRow>>) =>
		renderToStaticMarkup(
			<resources.ResultRow
				source={{ kind: "command", details: finished }}
				expanded={false}
				{...overrides}
			>
				<pre>BODY</pre>
			</resources.ResultRow>,
		);
	const collapsed = row({ onToggle: () => {} });
	expect(collapsed).toContain("Failed");
	expect(collapsed).toContain("12 min");
	expect(collapsed).toContain("exit 1");
	expect(collapsed).toContain("full e2e &lt;b&gt;");
	expect(collapsed).toContain('data-testid="background-result-teaser"');
	expect(collapsed).toContain(">141 passed (12.1m)<");
	expect(collapsed).toContain('aria-expanded="false"');
	expect(collapsed).not.toContain("BODY");
	expect(collapsed).not.toContain('data-testid="background-result-open"');

	const open = row({ onToggle: () => {}, expanded: true, onOpen: () => {} });
	expect(open).toContain("BODY");
	expect(open).not.toContain('data-testid="background-result-teaser"');
	expect(open).toContain("Open log");

	expect(row({})).not.toContain('data-testid="background-result-toggle"');
	expect(row({ source: { kind: "command", details: { ...finished, exitCode: 0 } } })).toContain(
		"Done",
	);
	expect(
		row({
			source: { kind: "command", details: { ...finished, status: "stopped", exitCode: null } },
		}),
	).toContain("Stopped");

	const subagent = renderToStaticMarkup(
		<resources.ResultRow
			source={{
				kind: "subagent",
				details: {
					childSessionId: "child",
					roleName: "reviewer",
					task: "review",
					status: "aborted",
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
				},
			}}
			expanded={false}
			metaLead={<span data-testid="meta-lead">gpt-6 · max</span>}
			meta="12 turns"
			teaser="Verdict: approve"
			onOpen={() => {}}
		/>,
	);
	expect(subagent).toContain("Subagent");
	expect(subagent).toContain("reviewer");
	expect(subagent).toContain("Stopped");
	expect(subagent).toMatch(/data-testid="meta-lead"[\s\S]*12 turns/);
	expect(subagent).toContain("Verdict: approve");
	expect(subagent).toContain("Transcript");
	expect(subagent).not.toContain("min<");
});

test("MCP rows offer per-chat actions by state: disable, enable, reconnect, and Settings for sign-in or approval", () => {
	const actions = (state: McpServerResourceSummary["state"]) =>
		mcpRowActions({ name: "docs", state, transport: "stdio" }).map((action) => action.id);
	expect(actions("connected")).toEqual(["disable"]);
	expect(actions("starting")).toEqual(["disable"]);
	expect(actions("disabled-in-chat")).toEqual(["enable"]);
	expect(actions("failed")).toEqual(["reconnect", "disable"]);
	expect(actions("disconnected")).toEqual(["reconnect", "disable"]);
	expect(actions("needs-sign-in")).toEqual(["settings", "disable"]);
	expect(actions("pending-approval")).toEqual(["settings"]);
	expect(actions("pending-reload")).toEqual([]);
	expect(actions("disabled-in-project")).toEqual([]);
	const registered = (state: McpServerResourceSummary["state"]) =>
		mcpRowActions({ name: "ext", state, transport: "http", registered: true }).map(
			(action) => action.id,
		);
	expect(registered("connected")).toEqual([]);
	expect(registered("failed")).toEqual(["reconnect"]);
	expect(registered("needs-sign-in")).toEqual(["settings"]);
});

test("the roster lists the chat's MCP servers as options whose actions live in their detail header, and hides them for older hosts", () => {
	const mcpServers: McpServerResourceSummary[] = [
		{ name: "linear", state: "needs-sign-in", transport: "http" },
		{ name: "fixture", state: "connected", toolCount: 2, transport: "stdio" },
		{ name: "quiet", state: "disabled-in-chat", transport: "stdio" },
	];
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			mcpServers={mcpServers}
			actions={{ "mcp:fixture": { pending: false, error: "Disable failed" } }}
		/>,
	);
	expect(html).toContain('data-testid="resources-mcp"');
	expect(html.match(/data-testid="resource-mcp"/g)).toHaveLength(3);
	expect(html).toMatch(/data-testid="resource-mcp-state"[^>]*>Connected · 2 tools</);
	expect(html).toMatch(
		/data-name="quiet" data-state="disabled-in-chat" data-resource-id="mcp:quiet"/,
	);
	expect(html).toMatch(
		/data-resource-id="mcp:fixture"[\s\S]*?role="option" data-focus-row-primary="true" aria-selected="false" aria-label="fixture: stdio · runs on host, Connected · 2 tools"/,
	);
	expect(html).not.toContain('data-testid="resource-mcp-detail"');
	expect(html).not.toContain('data-testid="resource-mcp-enable"');
	expect(html).not.toContain('data-testid="resource-mcp-disable"');
	expect(html).not.toContain("Disable failed");
	expect(openingTag(html, "resources-mcp-settings")).toContain('data-variant="ghost"');
	expect(rowHtml(html, "mcp:linear")).toContain(iconPath(RiErrorWarningLine));
	expect(rowHtml(html, "mcp:linear")).toMatch(/text-feedback-warning[^"]*">Needs sign-in</);
	expect(rowHtml(html, "mcp:fixture")).toContain(
		'<span class="size-6 rounded-full bg-text-muted"></span>',
	);
	expect(rowHtml(html, "mcp:fixture")).not.toContain("feedback-");
	expect(rowHtml(html, "mcp:quiet")).toContain(iconPath(RiIndeterminateCircleLine));
	expect(html.split('data-testid="resources-mcp"')[1]?.split('role="none"')[0]).toContain(
		iconPath(RiPlugLine),
	);
	expect(mcpResourceId("fixture")).toBe("mcp:fixture");

	const selected = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			mcpServers={mcpServers}
			selectedId="mcp:fixture"
		/>,
	);
	expect(selected).toMatch(
		/data-resource-id="mcp:fixture" data-focus-row="mcp:fixture" data-selected="true"/,
	);
	expect(selected).toMatch(/data-resource-id="build"[^>]*>[\s\S]*?aria-selected="false"/);

	const header = (
		server: McpServerResourceSummary,
		overrides: Partial<ComponentProps<typeof resources.ResourceDetailHeader>> = {},
	) =>
		renderRoster(
			<resources.ResourceDetailHeader
				subject={{ kind: "mcp", server }}
				now={NOW}
				authoritative
				actions={{}}
				{...overrides}
			/>,
		);
	const [linear, fixture] = mcpServers as [McpServerResourceSummary, McpServerResourceSummary];
	const detail = header(fixture, {
		actions: { "mcp:fixture": { pending: false, error: "Disable failed" } },
	});
	expect(detail).toMatch(/data-testid="resource-mcp-detail" data-name="fixture"/);
	expect(detail).toContain("Connected · 2 tools");
	expect(detail).toContain("Transport");
	expect(detail).toContain("stdio · runs on host");
	expect(detail).toMatch(/data-testid="resource-mcp-disable"[^>]*>Disable in this chat/);
	expect(detail).toContain("Disabling applies when the chat is idle — restarts this chat");
	expect(detail).toContain("Disable failed");
	expect(header(linear)).toMatch(/data-testid="resource-mcp-settings"[^>]*>Sign in/);
	const registered = header({
		name: "ext",
		state: "connected",
		transport: "http",
		registered: true,
	});
	expect(registered).toContain("Added by an extension");
	expect(registered).toContain("HTTP");
	expect(registered).not.toContain("Disabling applies when the chat is idle");
	expect(header(fixture, { authoritative: false })).toMatch(
		/data-testid="resource-mcp-disable"[^>]*disabled=""/,
	);

	const empty = renderRoster(<resources.ResourcesRoster {...rosterProps} mcpServers={[]} />);
	expect(empty).toMatch(/data-testid="resources-mcp" data-open="false"/);
	expect(empty).not.toContain("No MCP servers in this chat.");
	expect(
		renderRoster(
			<resources.ResourcesRoster
				{...rosterProps}
				mcpServers={[]}
				sections={{ mcp: { open: true, defaultOpen: false } }}
			/>,
		),
	).toContain("No MCP servers in this chat.");
	expect(renderRoster(<resources.ResourcesRoster {...rosterProps} />)).not.toContain(
		'data-testid="resources-mcp"',
	);
});

test("sections open by default only with live work or an MCP server needing attention, and a manual choice holds until that default changes", () => {
	const changes: Array<[string, boolean, boolean]> = [];
	const render = (overrides: Partial<ComponentProps<typeof resources.ResourcesRoster>>) =>
		renderRoster(
			<resources.ResourcesRoster
				{...rosterProps}
				finishedCommands={[{ ...command, id: "done", status: "completed", exitCode: 0 }]}
				finishedSubagents={[{ ...child, childSessionId: "child-done", status: "completed" }]}
				mcpServers={[{ name: "quiet", state: "connected", toolCount: 1, transport: "stdio" }]}
				onSectionChange={(section, open, defaultOpen) => changes.push([section, open, defaultOpen])}
				{...overrides}
			/>,
		);
	const open = (html: string, id: string) =>
		new RegExp(`data-testid="${id}" data-open="true"`).test(html);
	const idle = render({});
	expect(open(idle, "resources-subagents")).toBe(false);
	expect(open(idle, "resources-commands")).toBe(false);
	expect(open(idle, "resources-mcp")).toBe(false);
	const order = [...idle.matchAll(/data-section="(\w+)"/g)].map((match) => match[1]);
	expect(order).toEqual(["subagent", "command", "mcp"]);

	const busy = render({
		subagents: [child],
		mcpServers: [{ name: "figma", state: "needs-sign-in", transport: "http" }],
	});
	expect(open(busy, "resources-subagents")).toBe(true);
	expect(open(busy, "resources-commands")).toBe(false);
	expect(open(busy, "resources-mcp")).toBe(true);

	const closedByHand = { subagent: { open: false, defaultOpen: true } };
	expect(open(render({ subagents: [child], sections: closedByHand }), "resources-subagents")).toBe(
		false,
	);
	expect(open(render({ sections: closedByHand }), "resources-subagents")).toBe(false);
	const openedByHand = { command: { open: true, defaultOpen: false } };
	expect(open(render({ sections: openedByHand }), "resources-commands")).toBe(true);
	expect(open(render({ commands: [command], sections: openedByHand }), "resources-commands")).toBe(
		true,
	);
	expect(
		open(
			render({ commands: [command], sections: { command: { open: false, defaultOpen: false } } }),
			"resources-commands",
		),
	).toBe(true);
	expect(changes).toEqual([]);
});

test("a manual section choice dies on the first change of its default and never comes back with it", () => {
	const live = { subagents: [], commands: [command], mcpServers: [] };
	const idle = { subagents: [], commands: [], mcpServers: [] };
	let choices: resources.SectionChoices = { command: { open: false, defaultOpen: true } };
	const step = (groups: Parameters<typeof resources.rosterSectionDefaults>[0]) => {
		choices = resources.pruneSectionChoices(choices, resources.rosterSectionDefaults(groups));
		return choices;
	};
	const before = choices;
	expect(step(live)).toBe(before);
	expect(choices.command).toEqual({ open: false, defaultOpen: true });
	expect(step(idle)).toEqual({});
	expect(step(live)).toEqual({});

	const attention = [
		{ name: "figma", state: "needs-sign-in" as const, transport: "http" as const },
	];
	const fine = [
		{ name: "figma", state: "connected" as const, toolCount: 1, transport: "http" as const },
	];
	choices = { mcp: { open: false, defaultOpen: true } };
	expect(step({ ...idle, mcpServers: attention }).mcp).toEqual({ open: false, defaultOpen: true });
	expect(step({ ...idle, mcpServers: fine })).toEqual({});
	expect(step({ ...idle, mcpServers: attention })).toEqual({});
});

test("the fold's outcome tally and the header's count read one history even when the client holds more rows than the host tallied", () => {
	const finished = Array.from({ length: 4 }, (_, index) => ({
		...command,
		id: `done-${index}`,
		status: "completed" as const,
		exitCode: index === 3 ? 1 : 0,
		finishedAt: NOW - index * 60_000,
	}));
	const html = renderRoster(
		<resources.ResourcesRoster
			{...rosterProps}
			commands={[command]}
			finishedCommands={finished}
			history={{ commands: { ...noTally, done: 2 }, subagents: noTally }}
		/>,
	);
	expect(html).toContain("1 active · 4 finished");
	expect(html).toMatch(
		/data-testid="resources-fold"[^>]*aria-label="4 finished: 3 done, 1 failed, 0 stopped or interrupted"/,
	);
});

describe("the mounted roster", () => {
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

	beforeAll(() => {
		globals.IS_REACT_ACT_ENVIRONMENT = true;
		globals.window = dom.window;
		globals.document = dom.document;
	});
	afterAll(() => {
		globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
		globals.window = saved.window;
		globals.document = saved.document;
	});

	const fire = (target: Element, type: string, init: Record<string, unknown> = {}) =>
		act(async () => {
			const event = new dom.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, init);
			target.dispatchEvent(event);
		});

	test("a row pinned above the fold stays through a double-click on a row below it, then folds away", async () => {
		const finished = Array.from({ length: 7 }, (_, index) => ({
			...command,
			id: `old-${index}`,
			name: `old ${index}`,
			status: "completed" as const,
			exitCode: 0,
			startedAt: NOW - (index + 10) * 60_000,
			finishedAt: NOW - (index + 9) * 60_000,
		}));
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		const render = (selectedId: string) =>
			act(async () =>
				root.render(
					<TooltipProvider>
						<resources.ResourcesRoster
							{...rosterProps}
							finishedCommands={finished}
							subagents={[child]}
							history={{
								commands: { ...noTally, done: 7 },
								subagents: noTally,
							}}
							selectedId={selectedId}
						/>
					</TooltipProvider>,
				),
			);
		const shown = () =>
			[...container.querySelectorAll("[data-resource-id]")].map((row) =>
				row.getAttribute("data-resource-id"),
			);
		await render("old-6");
		expect(shown()).toContain("old-6");
		await render("child");
		expect(shown()).toContain("old-6");
		await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
		expect(shown()).not.toContain("old-6");
		await act(async () => root.unmount());
	});

	test("a click previews a row, a double-click keeps it, Enter previews and the arrows only move the selection", async () => {
		const opened: [string, string, string | undefined, string][] = [];
		const selected: string[] = [];
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<resources.ResourcesRoster
						{...rosterProps}
						commands={[command]}
						subagents={[child]}
						mcpServers={[{ name: "fixture", state: "connected", toolCount: 2, transport: "stdio" }]}
						sections={{ mcp: { open: true, defaultOpen: false } }}
						onSelect={(id) => selected.push(id)}
						onOpen={(target, intent) =>
							opened.push([target.resource, target.resourceId, target.name, intent])
						}
					/>
				</TooltipProvider>,
			),
		);
		const option = (id: string) => {
			const row = [...container.querySelectorAll("[data-resource-id]")].find(
				(candidate) => candidate.getAttribute("data-resource-id") === id,
			);
			const found = row?.querySelector('[role="option"]');
			if (!found) throw new Error(`no option ${id}`);
			return found;
		};

		await fire(option("build"), "click");
		await fire(option("build"), "dblclick");
		await fire(option("child"), "keydown", { key: "Enter" });
		await fire(option("mcp:fixture"), "click");
		expect(opened).toEqual([
			["command", "build", "Build <script>", "preview"],
			["command", "build", "Build <script>", "keep"],
			["subagent", "child", "scout", "preview"],
			["mcp", "fixture", "fixture", "preview"],
		]);
		expect(selected).toEqual(["build", "build", "child", "mcp:fixture"]);

		await fire(option("child"), "keydown", { key: "ArrowDown" });
		await fire(option("mcp:fixture"), "keydown", { key: "ArrowUp" });
		expect(selected.slice(4)).toEqual(["build", "build"]);
		expect(opened).toHaveLength(4);
		await act(async () => root.unmount());
	});

	test("a section header toggles its section, and the arrows skip what a collapsed section hides", async () => {
		const changes: Array<[string, boolean, boolean]> = [];
		const selected: string[] = [];
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<resources.ResourcesRoster
						{...rosterProps}
						commands={[command]}
						finishedSubagents={[{ ...child, childSessionId: "child-done", status: "completed" }]}
						mcpServers={[{ name: "figma", state: "failed", transport: "http" }]}
						onSelect={(id) => selected.push(id)}
						onSectionChange={(section, open, defaultOpen) =>
							changes.push([section, open, defaultOpen])
						}
					/>
				</TooltipProvider>,
			),
		);
		const toggle = (section: string) => {
			const found = container.querySelector(`[data-section="${section}"]`);
			if (!found) throw new Error(`no toggle ${section}`);
			return found;
		};
		await fire(toggle("subagent"), "click");
		await fire(toggle("command"), "click");
		await fire(toggle("mcp"), "click");
		expect(changes).toEqual([
			["subagent", true, false],
			["command", false, true],
			["mcp", false, true],
		]);
		const build = container.querySelector('[data-resource-id="build"] [role="option"]');
		if (!build) throw new Error("no build option");
		await fire(build, "keydown", { key: "ArrowDown" });
		expect(selected).toEqual(["mcp:figma"]);
		expect(container.querySelector('[data-resource-id="child-done"]')).toBeNull();
		await act(async () => root.unmount());
	});

	test("a card row previews on click and keeps on double-click, and the card's +N unused and tools call back", async () => {
		const calls: string[] = [];
		const container = dom.document.createElement("div");
		dom.document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<TooltipProvider>
					<resources.ResourcesCard
						{...cardProps}
						commands={[command]}
						mcpServers={[
							{ name: "fixture", state: "needs-sign-in", transport: "http" },
							{ name: "spare", state: "connected", toolCount: 2, transport: "stdio" },
						]}
						onOpen={(target, intent) =>
							calls.push(`${intent}:${target.resource}:${target.resourceId}`)
						}
						onOpenAll={() => calls.push("open-all")}
						onTogglePin={() => calls.push("pin")}
						onClose={() => calls.push("close")}
						onOpenMcpSettings={() => calls.push("settings")}
					/>
				</TooltipProvider>,
			),
		);
		const inspect = (id: string) => {
			const found = container
				.querySelector(`[data-resource-id="${id}"]`)
				?.querySelector('[data-testid="resource-inspect"]');
			if (!found) throw new Error(`no row ${id}`);
			return found;
		};
		const byTestId = (id: string) => {
			const found = container.querySelector(`[data-testid="${id}"]`);
			if (!found) throw new Error(`no ${id}`);
			return found;
		};
		await fire(inspect("build"), "click", { detail: 1 });
		await fire(inspect("build"), "click", { detail: 2 });
		await fire(inspect("build"), "dblclick");
		await fire(inspect("mcp:fixture"), "click", { detail: 0 });
		await fire(byTestId("resources-card-unused"), "click");
		await fire(byTestId("resources-card-open-all"), "click");
		await fire(byTestId("resources-card-pin"), "click");
		await fire(byTestId("resources-card-close"), "click");
		expect(calls).toEqual([
			"preview:command:build",
			"keep:command:build",
			"preview:mcp:fixture",
			"settings",
			"open-all",
			"pin",
			"close",
		]);
		await act(async () => root.unmount());
	});
});
