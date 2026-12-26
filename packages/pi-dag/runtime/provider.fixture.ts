import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const model = { provider: "dag-faux", id: "worker" };
export const faux = createFauxCore({
	provider: model.provider,
	api: "dag-faux",
	models: [{ id: model.id }],
	tokensPerSecond: 100_000,
});

export async function createTestRuntime(prompts?: string[]): Promise<ModelRuntime> {
	const runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
	runtime.registerProvider(model.provider, {
		api: faux.api,
		baseUrl: "http://faux.local",
		apiKey: "synthetic",
		streamSimple: (model, context, options) => {
			prompts?.push(JSON.stringify(context.messages));
			return faux.streamSimple(model, context, options);
		},
		models: faux.models,
	});
	return runtime;
}
