import type { ChatAttachment } from "../chat/types";
import { useAppStore } from "../store";
import { errorText, wsErrorCode } from "../transport";

/** Shows a refused message in its chat; one that may have run goes back to the chat's composer with its warning. */
export function showRefusedSend(
	sessionId: string,
	error: unknown,
	sentTurnId: string | undefined,
	text: string,
	attachments: readonly ChatAttachment[] = [],
): void {
	const store = useAppStore.getState();
	if (wsErrorCode(error) === "SEND_ALREADY_RECEIVED") {
		store.returnPromptToComposer(sessionId, { text, attachments, unconfirmed: true });
	} else store.appendErrorTurn(sessionId, errorText(error), sentTurnId);
}
