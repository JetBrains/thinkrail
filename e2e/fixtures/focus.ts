import { expect, type Locator } from "@playwright/test";

export function containsFocus(container: Locator): Promise<boolean> {
	return container.evaluate((element) => element.contains(document.activeElement));
}

export async function expectFocusInside(container: Locator): Promise<void> {
	await expect.poll(() => containsFocus(container)).toBe(true);
}
