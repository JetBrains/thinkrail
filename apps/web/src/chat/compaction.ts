import { selectCompactionTurnIds, useAppStore } from "@/store";
import { errorText, getTransport } from "@/transport";

export function compactChat(
	sessionId: string,
	options: { instructions?: string | undefined; prepare?: () => Promise<void> } = {},
): void {
	const observedTurnIds = selectCompactionTurnIds(useAppStore.getState(), sessionId);
	const { instructions, prepare } = options;
	void (prepare ? prepare() : Promise.resolve())
		.then(() =>
			getTransport().request("session.compact", {
				sessionId,
				...(instructions ? { instructions } : {}),
			}),
		)
		.catch((err) =>
			useAppStore
				.getState()
				.appendCompactionFailureUnlessObserved(sessionId, observedTurnIds, errorText(err)),
		);
}
