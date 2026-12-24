import type {
	ToolInteraction,
	ToolInteractionState,
	ToolPlacement,
} from "@thinkrail/extension-api/web";
import { useMemo } from "react";
import { useAppStore } from "@/store";
import { useChatActions } from "./ChatActions";
import { useFoldGeometry } from "./foldState";
import {
	useInteractionAccepting,
	useInteractionAnswers,
	useInteractionDocked,
	useInteractionFocusScope,
	useInteractionState,
} from "./interactionState";
import { isInteractiveTool, useToolRegistry } from "./toolRegistry";

export function useToolInteraction(
	toolCallId: string,
	toolName: string,
	dockPlacement?: ToolPlacement,
): ToolInteraction | undefined {
	const actions = useChatActions();
	const interaction = useInteractionState(toolCallId);
	const focusScope = useInteractionFocusScope();
	const prepareLayoutChange = useFoldGeometry();
	const response = interaction?.response;
	const superseded = interaction?.superseded ?? false;
	const ended = interaction?.terminal ?? false;
	const accepting = useInteractionAccepting(toolCallId);
	const answers = useInteractionAnswers();
	const docked = useInteractionDocked(toolCallId);
	const placement = dockPlacement ?? (docked ? "stub" : undefined);
	const hostProtocol = useAppStore((store) => store.protocolVersion) ?? undefined;
	const registry = useToolRegistry();
	const state = useMemo<ToolInteractionState>(
		() => ({ response, superseded, ended, accepting }),
		[response, superseded, ended, accepting],
	);
	return useMemo(() => {
		if (!answers || !isInteractiveTool(toolName, registry) || !actions || !focusScope) {
			return undefined;
		}
		return {
			state,
			respond: (value) => actions.respondToTool(toolCallId, value),
			focusScope,
			prepareLayoutChange,
			focusComposer: actions.focusComposer,
			focusTranscript: () => actions.focusToolCall(toolCallId),
			mayClaimFocus: () => actions.mayClaimFocus(toolCallId),
			landingChord: actions.landingChord,
			hostProtocol,
			placement,
		};
	}, [
		actions,
		answers,
		focusScope,
		hostProtocol,
		placement,
		prepareLayoutChange,
		registry,
		state,
		toolCallId,
		toolName,
	]);
}
