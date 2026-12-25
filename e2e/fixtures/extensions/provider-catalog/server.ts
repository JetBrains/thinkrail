import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";

const model: ProviderModelConfig = {
	id: "e2e-catalog-model",
	name: "E2E catalog model",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 1024,
	api: "openai-completions",
};

export default {
	name: "e2e-ext-catalog",
	title: "Catalog provider",
	description: "Registers a provider from its server half so the catalog can list it.",
	extensions: [
		(pi: ExtensionAPI) => {
			pi.registerProvider("e2e-catalog", {
				name: "E2E catalog",
				api: "openai-completions",
				baseUrl: "https://e2e-catalog.invalid/v1",
				apiKey: "e2e-catalog-key",
				models: [model],
			});
		},
	],
};
