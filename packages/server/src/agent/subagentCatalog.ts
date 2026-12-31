import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SubagentCatalogEntry, SubagentModelRef, SubagentPreview } from "@thinkrail/contracts";
import {
	type AgentDefinition,
	definitionProfile,
	discoverAgentDefinitions,
	previewSubagent,
} from "pi-subagents";
import { usePiRuntime } from "./agentSessionManager";
import { modelSettings, subagentCeilingFor } from "./delegation";
import { settledAvailableModels } from "./piRuntime";
import { SKILL_SEARCH_TOOL } from "./skillCatalog";
import { resolveSubagentModel } from "./subagentModels";

export function subagentCatalogEntry(definition: AgentDefinition): SubagentCatalogEntry {
	const { name, description, source, model, thinking } = definition;
	const { modelTier, modelVendor, maxPerRequest, relations, modelInvocable } = definition;
	const profile = definitionProfile(definition);
	return {
		name,
		description,
		source,
		...(model === undefined ? {} : { model }),
		...(thinking === undefined ? {} : { thinking }),
		relation: definition.relation === "auto" ? "auto" : profile.relation,
		access: profile.access,
		spawnDepth: profile.spawn.depth,
		backgroundCommands: profile.backgroundCommands,
		...(modelTier === undefined ? {} : { modelTier }),
		...(modelVendor === undefined ? {} : { modelVendor }),
		...(maxPerRequest === undefined ? {} : { maxPerRequest }),
		...(relations === undefined ? {} : { relations: [...relations] }),
		...(modelInvocable === false ? { modelInvocable } : {}),
		...(profile.budget.turns === undefined ? {} : { maxTurns: profile.budget.turns }),
		...(profile.budget.minutes === undefined ? {} : { maxMinutes: profile.budget.minutes }),
	};
}

export function listSubagentCatalog(cwd?: string, includeProject = false): SubagentCatalogEntry[] {
	return discoverAgentDefinitions({
		cwd: cwd ?? getAgentDir(),
		agentDir: getAgentDir(),
		includeProject: cwd !== undefined && includeProject,
	}).map(subagentCatalogEntry);
}

export function previewSubagentDefinition(
	definition: AgentDefinition,
	options: { workspaceId?: string; parent?: SubagentModelRef } = {},
): Promise<SubagentPreview> {
	return usePiRuntime((runtime) => {
		const available = settledAvailableModels(runtime);
		const { effective, ...preview } = previewSubagent(definition, {
			ceiling: subagentCeilingFor(options.workspaceId),
			availableModels: available,
			...(options.parent ? { parent: options.parent } : {}),
			tierModel: (request) => resolveSubagentModel(request, available, modelSettings()),
			readOnlyTools: [SKILL_SEARCH_TOOL],
			guardedBash: true,
		});
		return {
			relation: effective.relation,
			access: effective.access,
			ask: effective.ask,
			spawnDepth: effective.spawn.depth,
			spawnAgents: effective.spawn.agents === "all" ? "all" : [...effective.spawn.agents],
			backgroundCommands: effective.backgroundCommands,
			...(effective.budget.turns !== undefined ? { maxTurns: effective.budget.turns } : {}),
			...(effective.budget.minutes !== undefined ? { maxMinutes: effective.budget.minutes } : {}),
			...preview,
		};
	});
}
