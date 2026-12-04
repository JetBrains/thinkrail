import type {
	CustomEndpoint,
	CustomEndpointApi,
	CustomEndpointDraft,
	CustomEndpointModel,
	CustomEndpointProbe,
} from "@thinkrail/contracts";
import type { Translator } from "@thinkrail/locales/react";

export interface EndpointModelRow extends CustomEndpointModel {
	selected: boolean;
}

export interface EndpointDraft {
	id?: string;
	name: string;
	baseUrl: string;
	api: CustomEndpointApi;
	apiKey: string;
	hasSavedKey: boolean;
	removeKey: boolean;
	savedBaseUrl: string | null;
	models: EndpointModelRow[];
}

export const LOCAL_SERVER_PRESETS = [
	{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
	{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
	{ name: "vLLM", baseUrl: "http://127.0.0.1:8000/v1" },
	{ name: "llama.cpp", baseUrl: "http://127.0.0.1:8080/v1" },
] as const;

export function newEndpointDraft(): EndpointDraft {
	return {
		name: "",
		baseUrl: "",
		api: "openai-completions",
		apiKey: "",
		hasSavedKey: false,
		removeKey: false,
		savedBaseUrl: null,
		models: [],
	};
}

export function editEndpointDraft(endpoint: CustomEndpoint): EndpointDraft {
	return {
		id: endpoint.id,
		name: endpoint.name,
		baseUrl: endpoint.baseUrl,
		api: endpoint.api ?? "openai-completions",
		apiKey: "",
		hasSavedKey: endpoint.hasApiKey,
		removeKey: false,
		savedBaseUrl: endpoint.baseUrl,
		models: endpoint.models.map((model) => ({ ...model, selected: true })),
	};
}

export function applyPreset(
	draft: EndpointDraft,
	preset: (typeof LOCAL_SERVER_PRESETS)[number],
): EndpointDraft {
	const presetName = LOCAL_SERVER_PRESETS.some((other) => other.name === draft.name.trim());
	return {
		...draft,
		baseUrl: preset.baseUrl,
		name: draft.name.trim() === "" || presetName ? preset.name : draft.name,
	};
}

const RESPONSES_PATH = /\/responses\/?$/;

export function withBaseUrl(
	draft: EndpointDraft,
	baseUrl: string,
	apiSupported = true,
): EndpointDraft {
	return apiSupported && RESPONSES_PATH.test(baseUrl.trim())
		? { ...draft, baseUrl, api: "openai-responses" }
		: { ...draft, baseUrl };
}

export function addManualModel(draft: EndpointDraft, rawId: string): EndpointDraft {
	const id = rawId.trim();
	if (!id || draft.models.some((model) => model.id === id)) return draft;
	const row: EndpointModelRow = {
		id,
		contextWindow: null,
		maxTokens: null,
		reasoning: null,
		vision: null,
		tools: null,
		chatTemplateThinking: null,
		selected: true,
	};
	return { ...draft, models: [...draft.models, row] };
}

export function mergeProbe(
	draft: EndpointDraft,
	probe: Extract<CustomEndpointProbe, { ok: true }>,
): EndpointDraft {
	const known = new Map(draft.models.map((model) => [model.id, model]));
	const firstDetect = draft.models.length === 0;
	const reported = new Map(probe.models.map((model) => [model.id, model]));
	const merged = (model: CustomEndpointModel, previous: EndpointModelRow): EndpointModelRow => {
		const contextReplaced =
			previous.contextWindow !== null &&
			model.contextWindow !== null &&
			model.contextWindow !== previous.contextWindow;
		return {
			...model,
			contextWindow: model.contextWindow ?? previous.contextWindow,
			maxTokens: model.maxTokens ?? (contextReplaced ? null : previous.maxTokens),
			reasoning: model.reasoning ?? previous.reasoning,
			vision: model.vision ?? previous.vision,
			chatTemplateThinking: model.chatTemplateThinking ?? previous.chatTemplateThinking,
			selected: previous.selected,
		};
	};
	const existing = draft.models.map((row) => {
		const model = reported.get(row.id);
		return model ? merged(model, row) : row;
	});
	const added: EndpointModelRow[] = probe.models
		.filter((model) => !known.has(model.id))
		.map((model) => ({ ...model, selected: firstDetect }));
	const baseUrl = draft.baseUrl === draft.savedBaseUrl ? draft.baseUrl : probe.baseUrl;
	return { ...draft, baseUrl, models: [...existing, ...added] };
}

export function probeTarget(draft: EndpointDraft): { apiKey?: string; endpointId?: string } {
	if (draft.removeKey) return {};
	if (draft.apiKey.trim() || !draft.id) return { apiKey: draft.apiKey };
	return { endpointId: draft.id };
}

export function draftParams(draft: EndpointDraft, apiSupported = true): CustomEndpointDraft {
	const key = draft.removeKey ? "" : draft.apiKey.trim() || (draft.id ? undefined : "");
	return {
		...(draft.id ? { id: draft.id } : {}),
		name: draft.name.trim(),
		baseUrl: draft.baseUrl.trim(),
		...(apiSupported ? { api: draft.api } : {}),
		...(key === undefined ? {} : { apiKey: key }),
		models: draft.models
			.filter((model) => model.selected)
			.map(({ selected: _selected, ...model }) => model),
	};
}

function originOf(address: string): string | null {
	try {
		return new URL(address.trim()).origin;
	} catch {
		return null;
	}
}

export function addressMoved(draft: EndpointDraft): boolean {
	return draft.savedBaseUrl !== null && originOf(draft.baseUrl) !== originOf(draft.savedBaseUrl);
}

export function canSave(draft: EndpointDraft, apiSupported = true): boolean {
	return (
		(apiSupported || draft.api === "openai-completions") &&
		!addressMoved(draft) &&
		draft.name.trim() !== "" &&
		draft.baseUrl.trim() !== "" &&
		draft.models.some((model) => model.selected)
	);
}

type ProbeFailure = Extract<CustomEndpointProbe, { ok: false }>;

export function probeFailureText(t: Translator, failure: ProbeFailure): string {
	switch (failure.reason) {
		case "invalid-url":
			return t("settings.customEndpoints.failure.invalidUrl");
		case "unauthorized":
			return t("settings.customEndpoints.failure.unauthorized");
		case "timeout":
			return t("settings.customEndpoints.failure.timeout");
		case "unreachable":
			return t("settings.customEndpoints.failure.unreachable");
		case "no-models":
			return t("settings.customEndpoints.failure.noModels");
		case "not-openai":
			return failure.status === undefined
				? t("settings.customEndpoints.failure.notOpenai")
				: t("settings.customEndpoints.failure.http", { status: failure.status });
	}
}
