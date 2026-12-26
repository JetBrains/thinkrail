import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expectNativeStyles } from "./nativeStyles";
import { E2E_SCREENSHOT_DIR } from "./paths";
import { STANDALONE_EXTENSIONS_ENV } from "./standaloneExtensions";

export async function shot(target: Page | Locator, group: string, name: string): Promise<void> {
	await target.screenshot({
		path: join(E2E_SCREENSHOT_DIR, group, `${name}.png`),
		animations: "disabled",
	});
	if (process.env[STANDALONE_EXTENSIONS_ENV])
		await expectNativeStyles("goto" in target ? target : target.page(), `${group}/${name}`);
}
