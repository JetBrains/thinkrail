import { defineWebExtension } from "@thinkrail/extension-sdk/web";
import { ClaudeMemCard, claudeMemSummary } from "./ClaudeMemCard";

export default defineWebExtension({
	name: "claude-mem",
	toolRenderers: {
		claude_mem_search: { renderer: ClaudeMemCard, options: { summary: claudeMemSummary } },
		claude_mem_timeline: { renderer: ClaudeMemCard, options: { summary: claudeMemSummary } },
		claude_mem_observations: { renderer: ClaudeMemCard, options: { summary: claudeMemSummary } },
		claude_mem_save: { renderer: ClaudeMemCard, options: { summary: claudeMemSummary } },
	},
});
