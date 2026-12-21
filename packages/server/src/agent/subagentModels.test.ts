import { expect, test } from "bun:test";
import { DEFAULT_CONFIG, type WireModel } from "@thinkrail/contracts";
import type { TierCandidate } from "pi-subagents";
import { resolveSubagentModel, type SubagentModelSettings } from "./subagentModels";

const AUTO: SubagentModelSettings = {
	subagentStrongestModel: DEFAULT_CONFIG.subagentStrongestModel,
	subagentFastModel: DEFAULT_CONFIG.subagentFastModel,
	subagentAdvisorModel: DEFAULT_CONFIG.subagentAdvisorModel,
};

function candidate(provider: string, id: string, price = 1, reasoning = true): TierCandidate {
	return { provider, id, reasoning, cost: { input: price, output: price } };
}

function wire(provider: string, id: string): WireModel {
	return {
		provider,
		id,
		name: id,
		contextWindow: 200_000,
		reasoning: true,
		thinkingLevels: [],
	};
}

const OPUS = candidate("anthropic", "claude-opus-5-5", 20);
const HAIKU_OLD = candidate("anthropic", "claude-haiku-3", 0.5, false);
const HAIKU = candidate("anthropic", "claude-haiku-4-5", 1, false);
const GPT = candidate("openai", "gpt-6.2-sol", 15);
const GPT_MINI = candidate("openai", "gpt-5-mini", 0.4);
const BEDROCK = candidate("amazon-bedrock", "us.anthropic.claude-opus-5-5", 20);
const ALL = [OPUS, HAIKU_OLD, HAIKU, GPT, GPT_MINI, BEDROCK];
const PARENT = { provider: "anthropic", id: "claude-opus-5-5" };

test("auto tiers: fast takes the spawner's provider's newest cheap model, strongest its flagship", () => {
	expect(resolveSubagentModel({ agent: "scout", tier: "fast", parent: PARENT }, ALL, AUTO)).toEqual(
		{ model: { provider: "anthropic", id: "claude-haiku-4-5" } },
	);
	expect(
		resolveSubagentModel(
			{ agent: "scout", tier: "fast", parent: { provider: "openai", id: "gpt-6.2-sol" } },
			ALL,
			AUTO,
		),
	).toEqual({ model: { provider: "openai", id: "gpt-5-mini" } });
	expect(
		resolveSubagentModel({ agent: "x", tier: "strongest", parent: PARENT }, ALL, AUTO),
	).toEqual({ model: { provider: "anthropic", id: "claude-opus-5-5" } });
});

test("another vendor skips the spawner's vendor, including the same maker behind Bedrock", () => {
	const reviewer = resolveSubagentModel(
		{ agent: "reviewer", tier: "strongest", vendor: "other", parent: PARENT },
		ALL,
		AUTO,
	);
	expect(reviewer).toEqual({ model: { provider: "openai", id: "gpt-6.2-sol" } });
	const alone = resolveSubagentModel(
		{ agent: "reviewer", tier: "strongest", vendor: "other", parent: PARENT },
		[OPUS, BEDROCK, HAIKU],
		AUTO,
	);
	expect(alone).toEqual({
		model: { provider: "anthropic", id: "claude-opus-5-5" },
		note: 'No model from a vendor other than anthropic is available, so "reviewer" ran on anthropic/claude-opus-5-5.',
	});
});

test("a chosen tier model wins when available; an unavailable one falls back to auto", () => {
	const settings = { ...AUTO, subagentFastModel: wire("openai", "gpt-5-mini") };
	expect(
		resolveSubagentModel({ agent: "scout", tier: "fast", parent: PARENT }, ALL, settings),
	).toEqual({ model: { provider: "openai", id: "gpt-5-mini" } });
	expect(
		resolveSubagentModel({ agent: "scout", tier: "fast", parent: PARENT }, [OPUS, HAIKU], settings),
	).toEqual({ model: { provider: "anthropic", id: "claude-haiku-4-5" } });
	const strongest = { ...AUTO, subagentStrongestModel: wire("anthropic", "claude-opus-5-5") };
	expect(
		resolveSubagentModel(
			{ agent: "reviewer", tier: "strongest", vendor: "other", parent: PARENT },
			ALL,
			strongest,
		),
	).toEqual({ model: { provider: "openai", id: "gpt-6.2-sol" } });
});

test("the advisor follows its own setting: other provider, same provider, or one model", () => {
	const request = {
		agent: "advisor",
		tier: "strongest" as const,
		vendor: "other" as const,
		parent: PARENT,
	};
	expect(resolveSubagentModel(request, ALL, AUTO)).toEqual({
		model: { provider: "openai", id: "gpt-6.2-sol" },
	});
	expect(
		resolveSubagentModel(request, ALL, {
			...AUTO,
			subagentAdvisorModel: "strongest-same-provider",
		}),
	).toEqual({ model: { provider: "anthropic", id: "claude-opus-5-5" } });
	expect(
		resolveSubagentModel(request, ALL, {
			...AUTO,
			subagentAdvisorModel: wire("anthropic", "claude-haiku-4-5"),
		}),
	).toEqual({ model: { provider: "anthropic", id: "claude-haiku-4-5" } });
});

test("the advisor on the same provider never leaves it: chosen strongest, flagship and price fallback alike", () => {
	const settings: SubagentModelSettings = {
		...AUTO,
		subagentAdvisorModel: "strongest-same-provider",
	};
	const request = {
		agent: "advisor",
		tier: "strongest" as const,
		vendor: "other" as const,
		parent: { provider: "anthropic", id: "claude-haiku-4-5" },
	};
	expect(resolveSubagentModel(request, [HAIKU, GPT], settings)).toEqual({
		model: { provider: "anthropic", id: "claude-haiku-4-5" },
	});
	expect(
		resolveSubagentModel(request, [HAIKU, GPT], {
			...settings,
			subagentStrongestModel: wire("openai", "gpt-6.2-sol"),
		}),
	).toEqual({ model: { provider: "anthropic", id: "claude-haiku-4-5" } });
	expect(resolveSubagentModel(request, [HAIKU, GPT, BEDROCK], settings)).toEqual({
		model: { provider: "anthropic", id: "claude-haiku-4-5" },
	});
	expect(resolveSubagentModel(request, [GPT], settings)).toBeUndefined();
	expect(resolveSubagentModel(request, [HAIKU, OPUS, GPT], settings)).toEqual({
		model: { provider: "anthropic", id: "claude-opus-5-5" },
	});
});

test("without a listed flagship or cheap model the price heuristic decides", () => {
	const custom = [candidate("acme", "acme-large", 9), candidate("acme", "acme-small", 0.1, false)];
	const parent = { provider: "acme", id: "acme-large" };
	expect(resolveSubagentModel({ agent: "scout", tier: "fast", parent }, custom, AUTO)).toEqual({
		model: { provider: "acme", id: "acme-small" },
	});
	expect(resolveSubagentModel({ agent: "x", tier: "strongest", parent }, custom, AUTO)).toEqual({
		model: { provider: "acme", id: "acme-large" },
	});
});
