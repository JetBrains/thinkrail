import type { Page } from "@playwright/test";

export interface ClientFrame {
	method?: string;
	params?: { instructions?: string; projectId?: string; text?: string };
}

export async function observeClientFrames(page: Page, frames: ClientFrame[]): Promise<void> {
	await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
		const server = socket.connectToServer();
		socket.onMessage((message) => {
			try {
				frames.push(JSON.parse(String(message)) as ClientFrame);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => socket.send(message));
	});
}

export function promptTexts(frames: ClientFrame[]): string[] {
	return frames.flatMap((frame) =>
		frame.method === "session.prompt" && frame.params?.text ? [frame.params.text] : [],
	);
}
