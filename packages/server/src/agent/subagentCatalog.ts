import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import { definitionProfile, discoverAgentDefinitions } from "pi-subagents";

export function listSubagentCatalog(cwd?: string, includeProject = false): SubagentCatalogEntry[] {
	return discoverAgentDefinitions({
		cwd: cwd ?? getAgentDir(),
		agentDir: getAgentDir(),
		includeProject: cwd !== undefined && includeProject,
	}).map((definition) => {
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
	});
}
