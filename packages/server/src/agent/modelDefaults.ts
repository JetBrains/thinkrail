import type { WireModel } from "@thinkrail/contracts";
import { createPiSettings } from "./packages";

export const PI_DEFAULT_MODEL_PER_PROVIDER: Readonly<Record<string, string>> = {
	"amazon-bedrock": "us.anthropic.claude-opus-5-5",
	"ant-ling": "Ling-3.1-flash",
	anthropic: "claude-opus-5-5",
	openai: "gpt-6.2-sol",
	azure: "gpt-6.2-sol",
	"openai-codex": "gpt-6.2-sol",
	radius: "deepseek-v4.1-flash",
	nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
	deepseek: "deepseek-v4-pro",
	google: "gemini-4-argon",
	"google-vertex": "gemini-4-argon",
	"google-ai-ultra": "gemini-4-hydrogen",
	"github-copilot": "gpt-6.1-sol",
	openrouter: "moonshotai/kimi-k2.7-code",
	"vercel-ai-gateway": "zai/glm-5.3",
	xai: "grok-4.7",
	groq: "openai/gpt-oss-120b",
	cerebras: "gpt-oss-120b",
	zai: "glm-5.3",
	"zai-coding-cn": "glm-5.3",
	mistral: "mistral-medium-latest",
	minimax: "MiniMax-M3",
	"minimax-cn": "MiniMax-M3",
	moonshotai: "kimi-k2.7-code",
	"moonshotai-cn": "kimi-k2.7-code",
	huggingface: "moonshotai/Kimi-K2.7-Code",
	fireworks: "accounts/fireworks/models/kimi-k3",
	together: "moonshotai/Kimi-K3",
	baseten: "zai-org/GLM-5.3",
	opencode: "kimi-k3.1-pro",
	"opencode-go": "kimi-k3.1-pro",
	"kimi-coding": "kimi-for-coding",
	meta: "muse-spark-1.3",
	"cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
	"cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
	"qwen-token-plan": "qwen3.8-max",
	"qwen-token-plan-cn": "qwen3.8-max",
	"qwen-token-plan-individual": "qwen3.8-max",
	"qwen-token-plan-individual-cn": "qwen3.8-max",
	xiaomi: "mimo-v2.6-pro",
	"xiaomi-token-plan-cn": "mimo-v2.6-pro",
	"xiaomi-token-plan-ams": "mimo-v2.6-pro",
	"xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

export const CHEAP_MODELS: ReadonlyArray<readonly [provider: string, idPrefix: string]> = [
	["anthropic", "claude-haiku"],
	["openai", "gpt-5-mini"],
	["openai", "gpt-4o-mini"],
	["openai", "gpt-4.1-mini"],
	["google", "gemini-2.5-flash"],
	["google", "gemini-flash"],
	["xai", "grok-build"],
];

export function preferredDefaultModel<T extends Pick<WireModel, "provider" | "id">>(
	available: readonly T[],
): T | undefined {
	for (const [provider, id] of Object.entries(PI_DEFAULT_MODEL_PER_PROVIDER)) {
		const match = available.find((model) => model.provider === provider && model.id === id);
		if (match) return match;
	}
	for (const id of Object.values(PI_DEFAULT_MODEL_PER_PROVIDER)) {
		const match = available.find((model) => model.id === id);
		if (match) return match;
	}
	return available[0];
}

export function piDefaultModelRef() {
	const { defaultProvider: provider, defaultModel: id } = createPiSettings(
		process.cwd(),
		undefined,
		{ projectTrusted: false, packages: "all" },
	).getGlobalSettings();
	return provider && id ? { provider, id } : undefined;
}
