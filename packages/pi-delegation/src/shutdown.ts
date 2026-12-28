import type { AgentSession } from "@earendil-works/pi-coding-agent";

const SHUTDOWN_BUDGET_MS = 2_000;

/** Sends the child's one `session_shutdown`, then disposes it even when a handler never settles. */
export async function shutDownSession(session: AgentSession): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, SHUTDOWN_BUDGET_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
		session.dispose();
	}
}
