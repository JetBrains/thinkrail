import type { AgentSession } from "@earendil-works/pi-coding-agent";

const SHUTDOWN_BUDGET_MS = 2_000;

export async function withinBudget(work: Promise<unknown>): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			work,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, SHUTDOWN_BUDGET_MS);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

export async function shutDownSession(session: AgentSession): Promise<void> {
	try {
		await withinBudget(session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }));
	} finally {
		session.dispose();
	}
}
