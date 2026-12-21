import type { AppConfig, SubagentAdvisorModel, SubagentTierModel } from "@thinkrail/contracts";
import { sameModel } from "@thinkrail/contracts";
import {
	type ModelTier,
	modelVendor,
	pickTierModel,
	type TierCandidate,
	type TierChoice,
	type TierRequest,
} from "pi-subagents";
import { CHEAP_MODELS, PI_DEFAULT_MODEL_PER_PROVIDER } from "./modelDefaults";

export type SubagentModelSettings = Pick<
	AppConfig,
	"subagentStrongestModel" | "subagentFastModel" | "subagentAdvisorModel"
>;

export const ADVISOR_AGENT = "advisor";

type ModelRef = Pick<TierCandidate, "provider" | "id">;

function ref(model: ModelRef): ModelRef {
	return { provider: model.provider, id: model.id };
}

function chosen(
	choice: SubagentTierModel | SubagentAdvisorModel,
	available: readonly TierCandidate[],
): TierCandidate | undefined {
	return typeof choice === "object"
		? available.find((model) => sameModel(model, choice))
		: undefined;
}

function parentFirst<T extends readonly [string, ...unknown[]]>(
	entries: readonly T[],
	parent: ModelRef | undefined,
): T[] {
	return [
		...entries.filter(([provider]) => provider === parent?.provider),
		...entries.filter(([provider]) => provider !== parent?.provider),
	];
}

function flagship(
	available: readonly TierCandidate[],
	parent: ModelRef | undefined,
	accept: (model: TierCandidate) => boolean,
): TierCandidate | undefined {
	for (const [provider, id] of parentFirst(Object.entries(PI_DEFAULT_MODEL_PER_PROVIDER), parent)) {
		const match = available.find((model) => model.provider === provider && model.id === id);
		if (match && accept(match)) return match;
	}
	return undefined;
}

function cheap(
	available: readonly TierCandidate[],
	parent: ModelRef | undefined,
	accept: (model: TierCandidate) => boolean,
): TierCandidate | undefined {
	for (const [provider, prefix] of parentFirst(CHEAP_MODELS, parent)) {
		const match = available
			.filter(
				(model) => model.provider === provider && model.id.startsWith(prefix) && accept(model),
			)
			.sort((a, b) => b.id.localeCompare(a.id))[0];
		if (match) return match;
	}
	return undefined;
}

function autoTier(
	tier: ModelTier,
	available: readonly TierCandidate[],
	parent: ModelRef | undefined,
	accept: (model: TierCandidate) => boolean,
): TierCandidate | undefined {
	return tier === "fast" ? cheap(available, parent, accept) : flagship(available, parent, accept);
}

export function resolveSubagentModel(
	request: TierRequest,
	available: readonly TierCandidate[],
	settings: SubagentModelSettings,
): TierChoice | undefined {
	let wanted = request;
	let pool = available;
	if (request.agent === ADVISOR_AGENT) {
		const advisor = chosen(settings.subagentAdvisorModel, available);
		if (advisor) return { model: ref(advisor) };
		const { vendor: _vendor, ...rest } = request;
		const sameProvider = settings.subagentAdvisorModel === "strongest-same-provider";
		wanted = { ...rest, tier: "strongest", ...(sameProvider ? {} : { vendor: "other" }) };
		const provider = request.parent?.provider;
		if (sameProvider && provider !== undefined)
			pool = available.filter((model) => model.provider === provider);
	}
	const tier = wanted.tier ?? "strongest";
	const parent = wanted.parent;
	const parentVendor = parent ? modelVendor(parent) : undefined;
	const other = wanted.vendor === "other" && parentVendor !== undefined;
	const accept = (model: TierCandidate) => !other || modelVendor(model) !== parentVendor;
	const pick = chosen(
		tier === "fast" ? settings.subagentFastModel : settings.subagentStrongestModel,
		pool,
	);
	if (pick && accept(pick)) return { model: ref(pick) };
	const auto = autoTier(tier, pool, parent, accept);
	if (auto) return { model: ref(auto) };
	const ranked = pickTierModel({ ...wanted, tier }, pool);
	if (!other || !ranked?.note) return ranked;
	const fallback = pick ?? autoTier(tier, available, parent, () => true) ?? ranked.model;
	return {
		model: ref(fallback),
		note: `No model from a vendor other than ${parentVendor} is available, so "${request.agent}" ran on ${fallback.provider}/${fallback.id}.`,
	};
}
