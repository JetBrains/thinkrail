import { t } from "@thinkrail/locales/react";
import { mayHaveRun, type SendNotice, selectErrorTurnWouldVanish, useAppStore } from "../store";
import { errorText, RequestError, RequestTimeoutError, wsErrorCode } from "../transport";
import type { ChatAttachment } from "./types";

interface RefusedSend {
	text: string;
	attachments?: readonly ChatAttachment[];
	sentAt: number;
	sentTurnId?: string | undefined;
	previous?: SendNotice | null;
}

function unconfirmedNotice(error: unknown): SendNotice | null {
	if (wsErrorCode(error) === "SEND_ALREADY_RECEIVED") return { kind: "unconfirmed" };
	if (wsErrorCode(error) === "REQUEST_REPLY_NOT_KEPT") return { kind: "unanswered" };
	if (error instanceof RequestError && error.resent && error.code === "ACCESS_DENIED")
		return { kind: "unanswered" };
	if (!(error instanceof RequestTimeoutError)) return null;
	return { kind: error.sent ? "unanswered" : "unreachable" };
}

export function failedBeforeSend(error: unknown): unknown {
	if (error instanceof RequestTimeoutError || wsErrorCode(error) === "REQUEST_REPLY_NOT_KEPT")
		return new RequestTimeoutError(errorText(error), false);
	return error instanceof RequestError
		? new RequestError(error.code, error.message, error.detail)
		: error;
}

export function settleRefusedSend(
	sessionId: string,
	error: unknown,
	{ text, attachments = [], sentAt, sentTurnId, previous = null }: RefusedSend,
): boolean {
	const store = useAppStore.getState();
	const code = wsErrorCode(error);
	const removing = code === "WORKSPACE_REMOVING";
	const reason = removing ? t("chat.view.workspaceRemoving") : errorText(error);
	const earlier = mayHaveRun(previous) ? previous : null;
	const unconfirmed = unconfirmedNotice(error);
	if (!unconfirmed && !selectErrorTurnWouldVanish(store, sessionId, sentTurnId)) {
		store.appendErrorTurn(sessionId, reason, sentTurnId);
		if (sentTurnId !== undefined && !removing && code !== "FRAME_TOO_LARGE") return false;
		store.returnPromptToComposer(sessionId, { text, attachments, sentAt, notice: earlier });
		return true;
	}
	const notice = unconfirmed ?? { kind: "refused", reason };
	store.returnPromptToComposer(sessionId, {
		text,
		attachments,
		sentAt,
		notice: mayHaveRun(notice) ? notice : (earlier ?? notice),
		sentTurnId,
	});
	return true;
}
