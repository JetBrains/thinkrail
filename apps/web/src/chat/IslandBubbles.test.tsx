import { expect, test } from "bun:test";
import type { BackgroundCommandSummary, SubagentResourceSummary } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import {
	IslandBubbles,
	type IslandBubblesProps,
	RECENT_FINISH_MS,
	recentFinishes,
} from "./IslandBubbles";

const command: BackgroundCommandSummary = {
	id: "dev",
	sessionId: "chat",
	name: "dev",
	command: "bun run dev",
	status: "running",
	startedAt: 0,
};
const child: SubagentResourceSummary = {
	childSessionId: "child",
	parentSessionId: "chat",
	roleName: "scout",
	task: "Map the composer",
	status: "running",
	createdAt: new Date(0).toISOString(),
};
const resources: NonNullable<IslandBubblesProps["resources"]> = {
	commands: [],
	subagents: [],
	finishedAt: [],
	now: 0,
	authoritative: true,
	actions: {},
	onInspect: () => {},
	onOpenResources: () => {},
	onStopCommand: () => {},
	onStopSubagent: () => {},
};
const props: IslandBubblesProps = {
	placement: "island",
	resources,
	queue: { steering: [], followUp: [] },
	onEditQueued: () => {},
	onRemoveQueued: () => {},
	onOpenFinished: () => {},
};
const render = (overrides: Partial<IslandBubblesProps>) =>
	renderToStaticMarkup(<IslandBubbles {...props} {...overrides} />);

test("nothing in the background renders no bubbles at all", () => {
	expect(render({})).toBe("");
	expect(render({ resources: null })).toBe("");
});

test("each kind of background work gets its own counted bubble in a fixed order", () => {
	const html = render({
		resources: {
			...resources,
			commands: [command],
			subagents: [child, { ...child, childSessionId: "c2" }],
		},
		queue: { steering: ["keep the pill"], followUp: [] },
	});
	const subagents = html.indexOf('data-testid="island-bubble-subagents"');
	const commands = html.indexOf('data-testid="island-bubble-commands"');
	const queue = html.indexOf('data-testid="island-bubble-queue"');
	expect(subagents).toBeGreaterThan(-1);
	expect(subagents).toBeLessThan(commands);
	expect(commands).toBeLessThan(queue);
	expect(html).toContain('aria-label="2 subagents running"');
	expect(html).toContain('aria-label="1 command running"');
	expect(html).toContain('aria-label="1 queued message"');
	expect(html).toMatch(/data-testid="island-bubble-stack"[^>]*aria-label="4 in the background"/);
	expect(html).toMatch(/data-testid="island-bubble-stack"[^>]*class="[^"]*@md:hidden/);
	expect(html).toMatch(/data-testid="island-bubble-queue"[^>]*data-live="false"/);
});

test("a single kind needs no stack, and the footer placement uses the small bubbles", () => {
	const html = render({ placement: "footer", resources: { ...resources, commands: [command] } });
	expect(html).not.toContain("island-bubble-stack");
	expect(html).toContain('data-placement="footer"');
	expect(html).toMatch(/data-testid="island-bubble-commands"[^>]*class="[^"]*h-24/);
});

test("only finishes inside the recent window count, and none from the future", () => {
	const now = 100_000;
	expect(recentFinishes([now - 1_000, now - RECENT_FINISH_MS, now - 30_000, now + 5], now)).toEqual(
		[now - 1_000],
	);
});
