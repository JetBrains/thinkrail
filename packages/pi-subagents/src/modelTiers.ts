import type { Model } from "@earendil-works/pi-ai";

export type ModelTier = "fast" | "strongest";
export type ModelVendorPreference = "other";
export const MODEL_TIERS: readonly ModelTier[] = ["fast", "strongest"];

type ModelRef = Pick<Model<string>, "provider" | "id">;

export type TierCandidate = ModelRef & {
	reasoning?: boolean;
	cost?: { input: number; output: number };
};

export interface TierRequest {
	agent: string;
	tier?: ModelTier;
	vendor?: ModelVendorPreference;
	parent?: ModelRef;
}

export interface TierChoice {
	model: ModelRef;
	note?: string;
}

const FAMILY_VENDOR: Readonly<Record<string, string>> = {
	claude: "anthropic",
	gpt: "openai",
	chatgpt: "openai",
	o: "openai",
	codex: "openai",
	davinci: "openai",
	gemini: "google",
	gemma: "google",
	palm: "google",
	grok: "xai",
	llama: "meta",
	muse: "meta",
	mistral: "mistral",
	mixtral: "mistral",
	codestral: "mistral",
	devstral: "mistral",
	magistral: "mistral",
	ministral: "mistral",
	pixtral: "mistral",
	deepseek: "deepseek",
	qwen: "alibaba",
	qwq: "alibaba",
	kimi: "moonshot",
	moonshot: "moonshot",
	glm: "zhipu",
	chatglm: "zhipu",
	minimax: "minimax",
	abab: "minimax",
	nemotron: "nvidia",
	nova: "amazon",
	titan: "amazon",
	command: "cohere",
	jamba: "ai21",
	phi: "microsoft",
	mimo: "xiaomi",
	ling: "ant",
	ring: "ant",
	sonar: "perplexity",
};

const VENDOR_ALIASES: Readonly<Record<string, string>> = {
	anthropic: "anthropic",
	openai: "openai",
	google: "google",
	meta: "meta",
	amazon: "amazon",
	mistral: "mistral",
	cohere: "cohere",
	ai21: "ai21",
	deepseek: "deepseek",
	qwen: "alibaba",
	alibaba: "alibaba",
	moonshot: "moonshot",
	moonshotai: "moonshot",
	zai: "zhipu",
	xai: "xai",
	nvidia: "nvidia",
	minimax: "minimax",
	writer: "writer",
};

const REGIONS = new Set(["us", "eu", "apac", "global", "jp", "au", "ca", "apne", "use"]);

export function modelVendor(model: ModelRef): string {
	const parts = (model.id.split("/").at(-1) ?? model.id).toLowerCase().split(".");
	while (parts.length > 1 && /^[a-z]+$/.test(parts[0] ?? "")) {
		const head = parts[0] ?? "";
		const vendor = VENDOR_ALIASES[head];
		if (vendor) return vendor;
		if (!REGIONS.has(head)) break;
		parts.shift();
	}
	const word = parts.join(".").split(/[^a-z0-9]+/)[0] ?? "";
	const stem = word.replace(/\d+$/, "");
	return FAMILY_VENDOR[word] ?? FAMILY_VENDOR[stem] ?? (stem || model.provider.toLowerCase());
}

function price(model: TierCandidate): number {
	return (model.cost?.input ?? 0) + (model.cost?.output ?? 0);
}

function ref(model: ModelRef): ModelRef {
	return { provider: model.provider, id: model.id };
}

function describe(model: ModelRef): string {
	return `${model.provider}/${model.id}`;
}

function byStrength(a: TierCandidate, b: TierCandidate): number {
	return price(b) - price(a) || b.id.localeCompare(a.id);
}

function bySpeed(a: TierCandidate, b: TierCandidate): number {
	return price(a) - price(b) || a.id.localeCompare(b.id);
}

export function rankTier(
	tier: ModelTier,
	pool: readonly TierCandidate[],
): TierCandidate | undefined {
	if (tier === "fast") return pool.filter((model) => price(model) > 0).sort(bySpeed)[0];
	const reasoning = pool.filter((model) => model.reasoning === true);
	return [...(reasoning.length > 0 ? reasoning : pool)].sort(byStrength)[0];
}

export function pickTierModel(
	request: TierRequest,
	available: readonly TierCandidate[],
): TierChoice | undefined {
	const tier = request.tier ?? "strongest";
	const parent = request.parent;
	if (request.vendor === "other" && parent) {
		const vendor = modelVendor(parent);
		const other = rankTier(
			tier,
			available.filter((model) => modelVendor(model) !== vendor),
		);
		if (other) return { model: ref(other) };
		const same = rankTier(tier, available);
		return same
			? {
					model: ref(same),
					note: `No model from a vendor other than ${vendor} is available, so "${request.agent}" ran on ${describe(same)}.`,
				}
			: undefined;
	}
	if (request.tier === undefined) return undefined;
	const own = parent ? available.filter((model) => model.provider === parent.provider) : [];
	const pick = rankTier(tier, own) ?? rankTier(tier, available);
	return pick ? { model: ref(pick) } : undefined;
}
