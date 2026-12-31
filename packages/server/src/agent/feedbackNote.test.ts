import { afterEach, expect, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FEEDBACK_SECTION, feedbackNote, setFeedbackCommand } from "./feedbackNote";

afterEach(() => setFeedbackCommand(null));

async function sections(): Promise<Record<string, string>> {
	const result: Record<string, string> = {};
	const pi = {
		on: (_name: string, handler: (event: unknown) => void) =>
			handler({ systemPromptOptions: { sections: result } }),
	} as unknown as ExtensionAPI;
	await feedbackNote(pi);
	return result;
}

test("the agent learns the feedback command only when the launcher provides one", async () => {
	expect(await sections()).toEqual({});
	setFeedbackCommand("'/opt/thinkrail' feedback");
	expect((await sections())[FEEDBACK_SECTION]).toContain(
		"'/opt/thinkrail' feedback <<'THINKRAIL_FEEDBACK'",
	);
});
