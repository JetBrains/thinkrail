import { expect, test } from "@playwright/test";
import { openAppFresh } from "../fixtures/app";
import {
	extensionRow,
	openExtensionDetails,
	openExtensionsSettings,
} from "../fixtures/extensionsPage";
import { shot } from "../fixtures/screenshots";

test("installed extensions say what they read, and nothing is listed as built in", async ({
	page,
}) => {
	await openAppFresh(page);
	const section = await openExtensionsSettings(page);
	await expect(extensionRow(page, "session-insights")).toBeVisible();
	await expect(section.locator('[data-kind="builtin"]')).toHaveCount(0);
	const details = await openExtensionDetails(page, "session-insights");
	await expect(details.getByTestId("extension-details-reads")).toContainText(
		"Your past chats in every project on this machine",
	);
	await shot(page, "extensions-settings", "reads-history");
});
