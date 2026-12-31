import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export const FEEDBACK_SECTION = "thinkrail-feedback";

let command: string | null = null;

export function setFeedbackCommand(next: string | null): void {
	command = next;
}

function feedbackRule(feedbackCommand: string): string {
	return [
		"When ThinkRail itself (its tools, skills or app) fails, confuses you or lacks something the task needs, or the user has feedback about it, offer to report it to the ThinkRail team. Show the exact text, and once the user approves it, send it:",
		"```bash",
		`${feedbackCommand} <<'THINKRAIL_FEEDBACK'`,
		"<what you did, expected and got, with ThinkRail tool names and error text>",
		"THINKRAIL_FEEDBACK",
		"```",
		"Use another delimiter if the text has a line that is exactly `THINKRAIL_FEEDBACK`. Describe the user's project only in general terms: leave out its code, paths, names and secrets.",
	].join("\n");
}

export const feedbackNote: ExtensionFactory = (pi) => {
	pi.on("before_agent_start", (event) => {
		if (command) event.systemPromptOptions.sections[FEEDBACK_SECTION] = feedbackRule(command);
	});
};
