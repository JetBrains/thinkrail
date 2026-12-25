import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatActions } from "./ChatActions";
import { ChatActionsContext } from "./ChatActions";
import { InteractionStatesContext } from "./interactionState";
import { useToolInteraction } from "./toolInteraction";
import { registerToolRenderer } from "./toolRegistry";

const noop = () => undefined;
const actions: ChatActions = {
	cancelAutomaticReveal: noop,
	focusComposer: noop,
	focusToolCall: noop,
	mayClaimFocus: () => true,
	landingChord: "F6",
	openSubagentTranscript: noop,
	respondToTool: async () => undefined,
	resultOpener: () => undefined,
	revealChatElement: noop,
};

registerToolRenderer("probe_question", () => null, { interactive: true });

function Probe() {
	const { interaction, interactionState } = useToolInteraction("call-1", "probe_question");
	return (
		<span data-interactive={interaction ? "yes" : "no"}>{String(interactionState?.response)}</span>
	);
}

const render = (answers: boolean | undefined) =>
	renderToStaticMarkup(
		<ChatActionsContext.Provider value={actions}>
			<InteractionStatesContext.Provider
				value={{
					states: { "call-1": { response: "Keep it", superseded: false, terminal: false } },
					focusScope: {},
					awaitingToolCallId: "call-1",
					answers,
				}}
			>
				<Probe />
			</InteractionStatesContext.Provider>
		</ChatActionsContext.Provider>,
	);

describe("an interactive call's answer controls", () => {
	test("are withheld from a connection that may not answer the chat's calls", () => {
		expect(render(undefined)).toContain('data-interactive="yes"');
		expect(render(true)).toContain('data-interactive="yes"');
		expect(render(false)).toContain('data-interactive="no"');
	});

	test("do not decide who sees the recorded answer", () => {
		expect(render(true)).toContain("Keep it");
		expect(render(false)).toContain("Keep it");
	});
});
