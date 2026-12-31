import { expect, test } from "bun:test";
import type { SubagentPreview } from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { EffectiveCapabilities } from "./EffectiveCapabilities";

const PREVIEW: SubagentPreview = {
	relation: "worker",
	access: "read-only",
	ask: "parent",
	spawnDepth: 1,
	spawnAgents: ["scout"],
	backgroundCommands: false,
	maxTurns: 30,
	maxMinutes: 20,
	lowered: [
		{ field: "access", from: "edit", to: "read-only" },
		{ field: "background_commands", from: "true", to: "false" },
		{ field: "max_turns", from: "60", to: "30" },
	],
	tools: ["read", "grep", "bash", "ask_parent"],
	model: { kind: "tier", tier: "fast", model: { provider: "anthropic", id: "claude-haiku-4-5" } },
	thinking: "high",
	peers: true,
};

const render = (preview: SubagentPreview | null, loading = false) =>
	renderToStaticMarkup(
		<TooltipProvider>
			<EffectiveCapabilities
				preview={preview}
				loading={loading}
				settingFor={(field) => (field === "access" ? "subagents-access" : undefined)}
				onOpenSetting={() => {}}
			/>
		</TooltipProvider>,
	);

test("the panel lists what a chat starts the agent with", () => {
	const markup = render(PREVIEW);
	for (const text of [
		"A fresh worker",
		"Read only",
		"Its parent",
		"Starts subagents 1 level down · scout",
		"No background commands",
		"30 turns · 20 minutes",
		"read, grep, bash, ask_parent",
		"Fast model: anthropic/claude-haiku-4-5",
		"A chat may also start it as a peer chat",
	])
		expect(markup).toContain(text);
});

test("lowered values carry the badge, a link to the setting where Settings has a row for it", () => {
	const markup = render(PREVIEW);
	expect(markup).toMatch(/<button[^>]*data-testid="agent-lowered-access"/);
	expect(markup).toMatch(/<span[^>]*data-testid="agent-lowered-background"/);
	expect(markup).toMatch(/<span[^>]*data-testid="agent-lowered-budget"/);
	expect(markup).not.toContain('data-testid="agent-lowered-tools"');
	expect(markup).toContain('data-setting-row="agent-effective-access"');
	expect(markup.match(/Lowered by your settings/g)).toHaveLength(3);
});

test("models: a pin, a missing pin, a tier with nothing available and the chat's own", () => {
	const model = (value: SubagentPreview["model"]) => render({ ...PREVIEW, model: value });
	expect(
		model({ kind: "pinned", ref: "opus", model: { provider: "anthropic", id: "claude-opus-4-5" } }),
	).toContain("anthropic/claude-opus-4-5");
	expect(model({ kind: "pinned", ref: "llama", problem: "missing" })).toContain(
		"“llama” isn&#x27;t available",
	);
	expect(model({ kind: "pinned", ref: "gpt", problem: "ambiguous" })).toContain(
		"“gpt” matches several models",
	);
	expect(model({ kind: "tier", tier: "strongest", vendor: "other" })).toContain(
		"Strongest model, other provider: none available, the chat&#x27;s model",
	);
	expect(model({ kind: "parent" })).toContain("The chat&#x27;s model");
	const { tools: _tools, thinking: _thinking, ...bare } = PREVIEW;
	expect(render({ ...bare, peers: false })).toContain("Peer chats are off in your settings");
});

test("loading shows a skeleton, an invalid draft says why there is nothing", () => {
	expect(render(null, true)).toContain('aria-busy="true"');
	expect(render(null)).toContain('data-testid="agent-effective-unavailable"');
});
