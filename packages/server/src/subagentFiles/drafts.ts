import type {
	SubagentDraft,
	SubagentImportCandidate,
	SubagentProblem,
	SubagentStarters,
} from "@thinkrail/contracts";
import {
	AGENT_TEMPLATES,
	type AgentDefinition,
	authorAgentDefinition,
	BUILTIN_AGENTS,
	describeAgentSchema,
	draftOf,
	formatAgentDefinition,
	inspectAgentDefinition,
	READ_ONLY_TOOLS,
	translateClaudeAgent,
} from "pi-subagents";
import { readClaudeAgentFiles } from "./subagentFiles";

export function builtinAgentDraft(name: string): SubagentDraft | undefined {
	const builtin = BUILTIN_AGENTS.find((definition) => definition.name === name);
	return builtin ? draftOf(builtin) : undefined;
}

export function readAgentText(markdown: string): {
	draft?: SubagentDraft;
	problems: SubagentProblem[];
} {
	const { definition, problems } = inspectAgentDefinition(markdown);
	return { ...(definition ? { draft: draftOf(definition) } : {}), problems };
}

export function authorAgentDraft(
	draft: SubagentDraft,
	existing?: string,
): { definition?: AgentDefinition; problems: SubagentProblem[] } {
	const { definition, problems } = authorAgentDefinition(draft, existing);
	return { ...(definition ? { definition } : {}), problems };
}

export function agentStarters(cwd: string | undefined, claudeDir: string): SubagentStarters {
	return {
		templates: AGENT_TEMPLATES.map((template) => ({ ...template })),
		imports: readClaudeAgentFiles(cwd, claudeDir).map((file): SubagentImportCandidate => {
			const { draft, dropped, problems } = translateClaudeAgent(file.markdown, file.path);
			return {
				path: file.path,
				origin: file.origin,
				...(draft ? { draft } : {}),
				dropped,
				problems,
			};
		}),
	};
}

export function agentGenerationContext(): { schema: string; tools: string[]; examples: string[] } {
	return {
		schema: describeAgentSchema(),
		tools: [...READ_ONLY_TOOLS, "bash", "edit", "write", "write_plan", "clone_repo"],
		examples: AGENT_TEMPLATES.slice(0, 2).map((template) => formatAgentDefinition(template)),
	};
}
