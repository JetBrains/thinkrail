import { expect, test } from "bun:test";
import { modelVendor, pickTierModel, rankTier, type TierCandidate } from "./modelTiers";

test.each([
	["anthropic", "claude-opus-5-5", "anthropic"],
	["amazon-bedrock", "us.anthropic.claude-opus-5-5", "anthropic"],
	["amazon-bedrock", "anthropic.claude-3-5-sonnet-20241022-v2:0", "anthropic"],
	["amazon-bedrock", "global.anthropic.claude-sonnet-4-5-20250929-v1:0", "anthropic"],
	["amazon-bedrock", "meta.llama3-1-70b-instruct-v1:0", "meta"],
	["amazon-bedrock", "amazon.nova-pro-v1:0", "amazon"],
	["amazon-bedrock", "openai.gpt-oss-120b-1:0", "openai"],
	["amazon-bedrock", "deepseek.r1-v1:0", "deepseek"],
	["google-vertex", "claude-opus-4-5@20251101", "anthropic"],
	["google-vertex", "gemini-4-argon", "google"],
	["google", "gemini-2.5-flash", "google"],
	["openrouter", "anthropic/claude-sonnet-4.5", "anthropic"],
	["openrouter", "openai/gpt-5", "openai"],
	["openrouter", "google/gemini-2.5-pro", "google"],
	["openrouter", "moonshotai/kimi-k2.7-code", "moonshot"],
	["openrouter", "x-ai/grok-4", "xai"],
	["openrouter", "qwen/qwen3.8-max", "alibaba"],
	["openai", "gpt-6.2-sol", "openai"],
	["openai", "o3-mini", "openai"],
	["openai-codex", "gpt-5.1-codex", "openai"],
	["github-copilot", "claude-sonnet-4.5", "anthropic"],
	["groq", "openai/gpt-oss-120b", "openai"],
	["fireworks", "accounts/fireworks/models/kimi-k3", "moonshot"],
	["cloudflare-workers-ai", "@cf/zai-org/glm-5.3", "zhipu"],
	["zai", "glm-5.3", "zhipu"],
	["deepseek", "deepseek-v4-pro", "deepseek"],
	["xai", "grok-4.7", "xai"],
	["mistral", "mistral-medium-latest", "mistral"],
	["qwen-token-plan", "qwen3.8-max", "alibaba"],
	["minimax", "MiniMax-M3", "minimax"],
	["nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia"],
	["xiaomi", "mimo-v2.6-pro", "xiaomi"],
	["custom", "acme-7b", "acme"],
])("%s/%s is made by %s", (provider, id, vendor) => {
	expect(modelVendor({ provider, id })).toBe(vendor);
});

const OPUS: TierCandidate = {
	provider: "anthropic",
	id: "claude-opus-5",
	reasoning: true,
	cost: { input: 15, output: 75 },
};
const HAIKU: TierCandidate = {
	provider: "anthropic",
	id: "claude-haiku-5",
	reasoning: false,
	cost: { input: 1, output: 5 },
};
const GPT: TierCandidate = {
	provider: "openai",
	id: "gpt-6",
	reasoning: true,
	cost: { input: 10, output: 40 },
};
const MINI: TierCandidate = {
	provider: "openai",
	id: "gpt-6-mini",
	reasoning: true,
	cost: { input: 0.5, output: 2 },
};
const FREE: TierCandidate = { provider: "local", id: "llama-free", cost: { input: 0, output: 0 } };
const ALL = [HAIKU, OPUS, MINI, GPT, FREE];

test("strongest is the priciest reasoning model; fast the cheapest priced one", () => {
	expect(rankTier("strongest", ALL)).toBe(OPUS);
	expect(rankTier("fast", ALL)).toBe(MINI);
	expect(rankTier("fast", [FREE])).toBeUndefined();
	expect(rankTier("strongest", [HAIKU, FREE])).toBe(HAIKU);
});

test("a tier prefers the spawner's provider, then any provider", () => {
	const parent = { provider: "anthropic", id: "claude-opus-5" };
	expect(pickTierModel({ agent: "scout", tier: "fast", parent }, ALL)).toEqual({
		model: { provider: "anthropic", id: "claude-haiku-5" },
	});
	expect(
		pickTierModel({ agent: "scout", tier: "fast", parent: { provider: "local", id: "x" } }, ALL),
	).toEqual({ model: { provider: "openai", id: "gpt-6-mini" } });
	expect(pickTierModel({ agent: "x", parent }, ALL)).toBeUndefined();
});

test("another vendor avoids the spawner's vendor and falls back to it with a note", () => {
	const parent = { provider: "amazon-bedrock", id: "us.anthropic.claude-opus-5" };
	expect(
		pickTierModel({ agent: "reviewer", tier: "strongest", vendor: "other", parent }, ALL),
	).toEqual({ model: { provider: "openai", id: "gpt-6" } });
	const alone = pickTierModel({ agent: "advisor", tier: "strongest", vendor: "other", parent }, [
		HAIKU,
		OPUS,
	]);
	expect(alone?.model).toEqual({ provider: "anthropic", id: "claude-opus-5" });
	expect(alone?.note).toBe(
		'No model from a vendor other than anthropic is available, so "advisor" ran on anthropic/claude-opus-5.',
	);
	expect(pickTierModel({ agent: "advisor", vendor: "other", parent }, [])).toBeUndefined();
});
