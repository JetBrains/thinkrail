import type { Page } from "@playwright/test";
import { WS_CHANNELS } from "@thinkrail/contracts";

interface ClientRequest {
	method?: string;
	params?: Record<string, unknown>;
}

/** Makes the host's welcome announce `protocolVersion`, and shows `onRequest` every request the page sends. */
export async function serveOlderHost(
	page: Page,
	protocolVersion: number,
	onRequest?: (request: ClientRequest) => void,
): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			onRequest?.(JSON.parse(String(message)) as ClientRequest);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = JSON.parse(String(message)) as {
				channel?: string;
				data?: Record<string, unknown>;
			};
			browser.send(
				frame.channel === WS_CHANNELS.serverWelcome
					? JSON.stringify({ ...frame, data: { ...frame.data, protocolVersion } })
					: message,
			);
		});
	});
}
