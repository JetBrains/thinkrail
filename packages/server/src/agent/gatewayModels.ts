import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import {
	GATEWAY_MODEL_PROVIDER_PREFIX,
	type GatewayModelsProvider,
	type GatewayModelsPush,
} from "@thinkrail/contracts";
import { applyEdits, getNodeValue, modify, type Node } from "jsonc-parser";
import { logger } from "../log";
import { usePiRuntime } from "./agentSessionManager";
import {
	modelsPath,
	parseModelsConfig,
	publishModelsFileChange,
	readModelsSource,
	serializeModelsWrite,
	splitModelsSource,
	writeModelsFile,
} from "./modelsFile";

const log = logger("agent");

type Json = Record<string, unknown>;

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const COMPATIBLE_COMPAT = {
	supportsStore: false,
	supportsDeveloperRole: false,
	maxTokensField: "max_tokens",
} as const;
const COPIED_FIELDS = [
	"name",
	"reasoning",
	"input",
	"cost",
	"contextWindow",
	"maxTokens",
	"thinkingLevelMap",
	"promptCache",
	"inputLimits",
] as const;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function openAiModel(id: string): Json | undefined {
	const found = getBuiltinModels("openai").find((model) => model.id === id);
	return found ? { ...found } : undefined;
}

function copiedModel(model: Json, keepCompat: boolean): Json {
	const entry: Json = { id: model.id };
	for (const field of COPIED_FIELDS) if (model[field] !== undefined) entry[field] = model[field];
	if (keepCompat && isObject(model.compat)) {
		const { allowedFallbackModels: _fallbacks, ...compat } = model.compat;
		if (Object.keys(compat).length > 0) entry.compat = compat;
	}
	return entry;
}

function anthropicModels(ids: readonly string[]): Json[] {
	const catalog = getBuiltinModels("anthropic").map((model): Json => ({ ...model }));
	const chosen =
		ids.length === 0 ? catalog : catalog.filter((model) => ids.includes(String(model.id)));
	const unknown = ids.filter((id) => !catalog.some((model) => model.id === id));
	return [
		...chosen.map((model) => copiedModel(model, true)),
		...unknown.map((id) => ({ id, name: id, cost: ZERO_COST })),
	];
}

function compatibleModels(ids: readonly string[]): Json[] {
	return ids.map((id) => {
		const known = openAiModel(id);
		return known ? copiedModel(known, false) : { id, name: id, cost: ZERO_COST };
	});
}

/** The pi provider entry for one shared provider: the gateway's proxy URL and the person's token. */
export function gatewayProviderEntry(provider: GatewayModelsProvider): Json {
	const anthropic = provider.kind === "anthropic";
	return {
		name: provider.name,
		baseUrl: provider.baseUrl,
		api: anthropic ? "anthropic-messages" : "openai-completions",
		apiKey: provider.apiKey,
		...(anthropic ? {} : { compat: COMPATIBLE_COMPAT }),
		models: anthropic ? anthropicModels(provider.models) : compatibleModels(provider.models),
	};
}

function gatewayProviderIds(config: Node | undefined): string[] {
	const root = config ? getNodeValue(config) : undefined;
	const providers = isObject(root) && isObject(root.providers) ? root.providers : {};
	return Object.keys(providers).filter((id) => id.startsWith(GATEWAY_MODEL_PROVIDER_PREFIX));
}

/**
 * Puts one provider in with lines of its own: a later formatted edit reformats each line it touches whole,
 * and formatting here would reread the whole file for every provider.
 */
function withProvider(body: string, id: string, value: Json): string {
	const compact = JSON.stringify(value);
	const indented = JSON.stringify(value, null, "  ").replaceAll("\n", "\n    ");
	const edits = modify(body, ["providers", id], value, {}).map((edit) => ({
		...edit,
		content: edit.content.replace(compact, () => indented),
	}));
	return applyEdits(body, edits);
}

/** Replaces every `gateway-*` provider in pi's models.json with the gateway's current set; others stay untouched. */
export function setGatewayModels(push: GatewayModelsPush): Promise<void> {
	const wanted = new Map(
		push.providers.map((provider) => [
			`${GATEWAY_MODEL_PROVIDER_PREFIX}${provider.id}`,
			gatewayProviderEntry(provider),
		]),
	);
	return serializeModelsWrite(() =>
		usePiRuntime(async (runtime) => {
			const path = modelsPath();
			const source = readModelsSource(path);
			const config = parseModelsConfig(source);
			const stale = gatewayProviderIds(config).filter((id) => !wanted.has(id));
			if (source === undefined && wanted.size === 0) return;
			const { bom, body } = splitModelsSource(source);
			let next = body;
			for (const id of stale) {
				next = applyEdits(next, modify(next, ["providers", id], undefined, {}));
			}
			for (const [id, value] of wanted) next = withProvider(next, id, value);
			if (bom + next === source) return;
			writeModelsFile(path, bom + next);
			await runtime
				.refresh({ allowNetwork: false })
				.catch((error: unknown) =>
					log.warn("pi runtime refresh after the gateway's models changed failed", error),
				);
			publishModelsFileChange();
		}),
	);
}
