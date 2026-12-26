import type { Page } from "@playwright/test";

export interface SentFrame<Params = Record<string, unknown>> {
	id?: string;
	params?: Params;
}

/** Collects the page's outgoing wire requests of one method as they are sent. */
export function recordSentFrames<Params = Record<string, unknown>>(
	page: Page,
	method: string,
): SentFrame<Params>[] {
	const frames: SentFrame<Params>[] = [];
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			try {
				const frame = JSON.parse(String(payload)) as SentFrame<Params> & { method?: string };
				if (frame.method === method) frames.push(frame);
			} catch {}
		});
	});
	return frames;
}
