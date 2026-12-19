import { type SessionState, SUBAGENT_QUESTIONS_PROTOCOL_VERSION } from "@thinkrail/contracts";

/** A client below v155 cannot answer a subagent's question, so it never sees one as needs-input. */
export function stateForProtocol<T extends { state: SessionState }>(
	record: T,
	protocolVersion: number | undefined,
): T {
	if (
		protocolVersion === undefined ||
		protocolVersion >= SUBAGENT_QUESTIONS_PROTOCOL_VERSION ||
		record.state.needsInput?.kind !== "subagent-question"
	)
		return record;
	return { ...record, state: { ...record.state, needsInput: null } };
}
