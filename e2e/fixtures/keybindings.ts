import type { Page } from "@playwright/test";
import type { KeybindingOverrides } from "@thinkrail/contracts";
import { withWireAt } from "./wire";

export async function setKeybindings(page: Page, keybindings: KeybindingOverrides): Promise<void> {
	await withWireAt(page.url(), (wire) =>
		wire.request("settings.update", { config: { keybindings } }),
	);
}

export async function resetKeybindings(page: Page): Promise<void> {
	if (page.isClosed() || !page.url().startsWith("http")) return;
	await setKeybindings(page, {});
}
