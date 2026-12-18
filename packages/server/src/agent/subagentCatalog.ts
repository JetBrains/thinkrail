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
		const profile = definitionProfile(definition);
		return {
			name,
			description,
			source,
			...(model === undefined ? {} : { model }),
			...(thinking === undefined ? {} : { thinking }),
			relation: profile.relation,
			access: profile.access,
			spawnDepth: profile.spawn.depth,
			backgroundCommands: profile.backgroundCommands,
		};
	});
}
