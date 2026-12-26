import { expect, type Page, type WebSocketRoute } from "@playwright/test";

/** Lets the first socket connect, then keeps every reconnect pending until `restore()`. */
export async function holdReconnect(page: Page) {
	let firstSocket: WebSocketRoute | undefined;
	let socketsOpened = 0;
	let allowReconnect: () => void = () => {};
	const reconnectAllowed = new Promise<void>((resolve) => {
		allowReconnect = resolve;
	});
	const status = page.getByTestId("connection-status");
	await page.routeWebSocket(/\/ws(\?|$)/, async (socket) => {
		socketsOpened += 1;
		if (socketsOpened > 1) await reconnectAllowed;
		firstSocket ??= socket;
		socket.connectToServer();
	});
	return {
		close: () => firstSocket?.close(),
		async drop() {
			await firstSocket?.close();
			await expect(status).not.toHaveAttribute("data-status", "connected");
		},
		async restore() {
			allowReconnect();
			await expect(status).toHaveAttribute("data-status", "connected");
			await expect.poll(() => socketsOpened).toBeGreaterThan(1);
		},
	};
}
