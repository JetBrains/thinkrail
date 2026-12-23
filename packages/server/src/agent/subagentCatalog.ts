import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SubagentCatalogEntry } from "@thinkrail/contracts";
import { type AgentDefinition, discoverAgentDefinitions } from "pi-subagents";

function definitions(cwd: string | undefined, includeProject: boolean): AgentDefinition[] {
	return discoverAgentDefinitions({
		cwd: cwd ?? getAgentDir(),
		agentDir: getAgentDir(),
		includeProject: cwd !== undefined && includeProject,
	});
}

export function listSubagentCatalog(cwd?: string, includeProject = false): SubagentCatalogEntry[] {
	return definitions(cwd, includeProject).map(({ name, description, source, model, thinking }) => ({
		name,
		description,
		source,
		...(model === undefined ? {} : { model }),
		...(thinking === undefined ? {} : { thinking }),
	}));
}

export function listSubagentDefinitionFiles(
	cwd: string,
	includeProject: boolean,
): { name: string; description: string; filePath?: string }[] {
	return definitions(cwd, includeProject).map(({ name, description, filePath }) => ({
		name,
		description,
		...(filePath === undefined ? {} : { filePath }),
	}));
}
