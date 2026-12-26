import type { Page } from "@playwright/test";
import type { SessionResources, WsClientMessage, WsParams } from "@thinkrail/contracts";

export async function serveRunningCommand(
	page: Page,
	onFrame?: (frame: WsClientMessage) => void,
): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			onFrame?.(frame);
			if ("method" in frame && frame.method === "session.resources") {
				const scope = frame.params as WsParams<"session.resources">;
				const result: SessionResources = {
					...scope,
					commands: [
						{
							id: "cmd-dev",
							sessionId: scope.sessionId,
							name: "dev",
							command: "bun run dev",
							status: "running",
							startedAt: Date.now() - 60_000,
						},
					],
					subagents: [],
				};
				browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
				return;
			}
			server.send(message);
		});
	});
}
