import { DELEGATE_PARALLEL_TOOL } from "@thinkrail/contracts";
import { registerToolRenderer } from "../../toolRegistry";
import { AgentCard } from "./AgentCard";
import { BreakdownCard, breakdownSummary } from "./BreakdownCard";
import { agentSummary } from "./runDetails";

registerToolRenderer("Agent", AgentCard, {
	summary: agentSummary,
	prominence: "primary",
	frame: "row",
});
registerToolRenderer("get_subagent_result", AgentCard, { summary: agentSummary });
registerToolRenderer(DELEGATE_PARALLEL_TOOL, BreakdownCard, {
	summary: breakdownSummary,
	chrome: "bare",
	prominence: "primary",
	interactive: true,
});
