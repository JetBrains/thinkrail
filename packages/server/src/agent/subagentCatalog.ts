import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import { discoverAgentDefinitions, resolveDefinitionThinking } from "pi-subagents";
import { listSettledModels } from "./agentSessionManager";

export async function listSubagentCatalog(
	cwd?: string,
	includeProject = false,
): Promise<SubagentCatalogEntry[]> {
	const definitions = discoverAgentDefinitions({
		cwd: cwd ?? getAgentDir(),
		agentDir: getAgentDir(),
		includeProject: cwd !== undefined && includeProject,
	});
	const models = definitions.some(({ model, thinking }) => !thinking && model?.includes(":"))
		? await listSettledModels()
		: [];
	return definitions.map((definition) => {
		const { name, description, source, model } = definition;
		const thinking = resolveDefinitionThinking(definition, models);
		return {
			name,
			description,
			source,
			...(model === undefined ? {} : { model }),
			...(thinking === undefined ? {} : { thinking }),
		};
	});
}
