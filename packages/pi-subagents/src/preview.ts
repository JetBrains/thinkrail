import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AgentDefinition } from "./definitions";
import { definitionTools, matchReference } from "./mapping";
import {
	type ModelTier,
	pickTierModel,
	type TierCandidate,
	type TierChoice,
	type TierRequest,
} from "./modelTiers";
import {
	type Allowance,
	type AllowanceField,
	type CapabilityProfile,
	type Ceiling,
	clampToAllowance,
	definitionProfile,
	describeAgents,
	rootAllowance,
} from "./profile";

type ModelRef = Pick<TierCandidate, "provider" | "id">;

export interface PreviewOptions {
	ceiling: Ceiling;
	availableModels: readonly TierCandidate[];
	parent?: ModelRef;
	/** The embedder's tier policy; absent = `pickTierModel`. */
	tierModel?: (request: TierRequest) => TierChoice | undefined;
	readOnlyTools?: readonly string[];
	guardedBash?: boolean;
}

export type PreviewModel =
	| { kind: "pinned"; ref: string; model?: ModelRef; problem?: "missing" | "ambiguous" }
	| { kind: "tier"; tier: ModelTier; vendor?: "other"; model?: ModelRef; note?: string }
	| { kind: "parent" };

export type LoweredField = Exclude<AllowanceField, "relation">;

export interface LoweredValue {
	field: LoweredField;
	from: string;
	to: string;
}

export interface SubagentPreview {
	effective: CapabilityProfile;
	lowered: LoweredValue[];
	/** Absent = pi's default tools. */
	tools?: string[];
	model: PreviewModel;
	thinking?: ThinkingLevel;
	peers: boolean;
}

function budgetText(value: number | undefined): string {
	return value === undefined ? "none" : String(value);
}

function loweredValues(
	preset: CapabilityProfile,
	effective: CapabilityProfile,
	allowance: Allowance,
): LoweredValue[] {
	const pairs: [LoweredField, string, string][] = [
		["access", preset.access, effective.access],
		["ask", preset.ask, effective.ask],
		["spawn_depth", String(preset.spawn.depth), String(effective.spawn.depth)],
		["spawn_agents", describeAgents(preset.spawn.agents), describeAgents(effective.spawn.agents)],
		[
			"background_commands",
			String(preset.backgroundCommands),
			String(effective.backgroundCommands),
		],
		["max_turns", budgetText(preset.budget.turns), budgetText(effective.budget.turns)],
		["max_minutes", budgetText(preset.budget.minutes), budgetText(effective.budget.minutes)],
	];
	return pairs
		.filter(
			([field, from, to]) =>
				from !== to &&
				(field !== "spawn_agents" || effective.spawn.depth > 0) &&
				(field !== "background_commands" || !allowance.backgroundCommands),
		)
		.map(([field, from, to]) => ({ field, from, to }));
}

function previewModel(definition: AgentDefinition, options: PreviewOptions): PreviewModel {
	if (definition.model !== undefined) {
		const { match } = matchReference(definition.model, options.availableModels);
		return "model" in match
			? { kind: "pinned", ref: definition.model, model: match.model }
			: { kind: "pinned", ref: definition.model, problem: match.reason };
	}
	if (definition.modelTier === undefined && definition.modelVendor === undefined)
		return { kind: "parent" };
	const request: TierRequest = {
		agent: definition.name,
		...(definition.modelTier !== undefined ? { tier: definition.modelTier } : {}),
		...(definition.modelVendor !== undefined ? { vendor: definition.modelVendor } : {}),
		...(options.parent ? { parent: options.parent } : {}),
	};
	const choice = options.tierModel
		? options.tierModel(request)
		: pickTierModel(request, options.availableModels);
	return {
		kind: "tier",
		tier: definition.modelTier ?? "strongest",
		...(definition.modelVendor !== undefined ? { vendor: definition.modelVendor } : {}),
		...(choice ? { model: choice.model } : {}),
		...(choice?.note !== undefined ? { note: choice.note } : {}),
	};
}

export function previewSubagent(
	definition: AgentDefinition,
	options: PreviewOptions,
): SubagentPreview {
	const preset = definitionProfile(definition, 0);
	const allowance = rootAllowance(options.ceiling);
	const effective = clampToAllowance(preset, allowance);
	const { tools } = definitionTools(definition, effective, {
		...(options.readOnlyTools !== undefined ? { readOnlyTools: options.readOnlyTools } : {}),
		...(options.guardedBash !== undefined ? { guardedBash: options.guardedBash } : {}),
	});
	return {
		effective,
		lowered: loweredValues(preset, effective, allowance),
		...(tools !== undefined ? { tools } : {}),
		model: previewModel(definition, options),
		...(definition.thinking !== undefined ? { thinking: definition.thinking } : {}),
		peers: options.ceiling.peers === true,
	};
}
