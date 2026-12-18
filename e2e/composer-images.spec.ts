import { expect, test } from "@playwright/test";
import { createWorkspaceViaDialog, openFixtureProject, revealWorkbenchTool } from "./fixtures/app";
import { expectComposerText } from "./fixtures/composer";

declare global {
	interface Window {
		__releaseDraftImageDecode?: () => void;
	}
}

async function openChatComposer(page: import("@playwright/test").Page): Promise<void> {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await expect(page.getByTestId("chat-input")).toBeVisible();
}

async function pastePng(
	page: import("@playwright/test").Page,
	width: number,
	height: number,
): Promise<void> {
	await page.getByTestId("chat-input").evaluate(
		async (el, size) => {
			const canvas = document.createElement("canvas");
			canvas.width = size.width;
			canvas.height = size.height;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("no 2d context");
			ctx.fillStyle = "#3366aa";
			ctx.fillRect(0, 0, size.width, size.height);
			const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
			if (!blob) throw new Error("toBlob failed");
			const file = new File([blob], "pasted.png", { type: "image/png" });
			const dt = new DataTransfer();
			dt.items.add(file);
			el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
		},
		{ width, height },
	);
}

test("pasting an oversized image downscales it to the 1568px long edge before it can be sent", async ({
	page,
}) => {
	await openChatComposer(page);

	await pastePng(page, 2400, 1600);

	const chip = page.getByTestId("composer-image");
	await expect(chip).toHaveCount(1);
	await expect(chip).toHaveAttribute("data-width", "1568");
	await expect(chip).toHaveAttribute("data-height", "1045");
	await expect(chip).toContainText("1568×1045");
});

test("pasting a small image leaves its dimensions untouched", async ({ page }) => {
	await openChatComposer(page);

	await pastePng(page, 640, 480);

	const chip = page.getByTestId("composer-image");
	await expect(chip).toHaveCount(1);
	await expect(chip).toHaveAttribute("data-width", "640");
	await expect(chip).toHaveAttribute("data-height", "480");
});

test("pasting a within-bounds BMP re-encodes it to a provider-accepted type", async ({ page }) => {
	await openChatComposer(page);

	await page.getByTestId("chat-input").evaluate(async (el) => {
		const w = 64;
		const h = 48;
		const rowSize = Math.ceil((w * 3) / 4) * 4;
		const size = 54 + rowSize * h;
		const view = new DataView(new ArrayBuffer(size));
		view.setUint8(0, 0x42);
		view.setUint8(1, 0x4d);
		view.setUint32(2, size, true);
		view.setUint32(10, 54, true);
		view.setUint32(14, 40, true);
		view.setInt32(18, w, true);
		view.setInt32(22, h, true);
		view.setUint16(26, 1, true);
		view.setUint16(28, 24, true);
		view.setUint32(34, rowSize * h, true);
		const file = new File([view.buffer], "shot.bmp", { type: "image/bmp" });
		const dt = new DataTransfer();
		dt.items.add(file);
		el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
	});

	const chip = page.getByTestId("composer-image");
	await expect(chip).toHaveCount(1);
	await expect(chip).toHaveAttribute("data-width", "64");
	await expect(chip).toHaveAttribute("data-height", "48");
	await expect(chip).toHaveAttribute("data-mime", "image/png");
	await expect(chip).toContainText("shot.bmp");
});

test("an undecodable provider-unsupported file is refused with an error chip, never attached raw", async ({
	page,
}) => {
	await openChatComposer(page);

	await page.getByTestId("chat-input").evaluate(async (el) => {
		const file = new File([new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04])], "photo.heic", {
			type: "image/heic",
		});
		const dt = new DataTransfer();
		dt.items.add(file);
		el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
	});

	const error = page.getByTestId("composer-image-error");
	await expect(error).toHaveCount(1);
	await expect(error).toContainText("photo.heic");
	await expect(page.getByTestId("composer-image")).toHaveCount(0);

	await error.getByRole("button", { name: "Dismiss" }).click();
	await expect(error).toHaveCount(0);
});

test("/compact preserves attached images and its draft until the images are removed", async ({
	page,
}) => {
	await openChatComposer(page);
	await pastePng(page, 640, 480);

	const input = page.getByTestId("chat-input");
	const command = "/compact preserve exact filenames";
	await input.fill(command);
	await page.getByTestId("chat-send").click();

	await expect(page.getByTestId("composer-command-error")).toContainText(
		"Remove images to use /compact",
	);
	await expectComposerText(input, command);
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	await expect(page.getByTestId("compaction-notice")).toHaveCount(0);
	await expect(page.locator('[data-testid="chat-message"][data-role="user"]')).toHaveCount(0);

	await page.getByRole("button", { name: "Remove image" }).click();
	await expect(page.getByTestId("composer-command-error")).toHaveCount(0);
	await expectComposerText(input, command);
});

test("draft image attachments survive a chat tab remount", async ({ page }, testInfo) => {
	await openChatComposer(page);
	await page.getByTestId("chat-input").fill("Keep this text and image together");
	await pastePng(page, 640, 480);
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	const chatTab = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).dblclick();
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	await chatTab.getByRole("tab").click();
	await expectComposerText(page.getByTestId("chat-input"), "Keep this text and image together");
	await page.screenshot({ path: testInfo.outputPath("draft-image-after-remount.png") });
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-width", "640");
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-height", "480");
});

test("draft images are isolated by chat and removed images do not return after remount", async ({
	page,
}) => {
	await openChatComposer(page);
	await pastePng(page, 640, 480);
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	await page.getByTestId("new-chat").first().click();
	const chats = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await expect(chats).toHaveCount(2);
	await expect(page.getByTestId("composer-image")).toHaveCount(0);
	await pastePng(page, 320, 240);
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-width", "320");
	await chats.first().getByRole("tab").click();
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-width", "640");
	await page.getByTestId("composer-image").getByRole("button").click();
	await expect(page.getByTestId("composer-image")).toHaveCount(0);
	await chats.last().getByRole("tab").click();
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-width", "320");
	await chats.first().getByRole("tab").click();
	await expect(page.getByTestId("composer-image")).toHaveCount(0);
});

test("pending image decoding survives a chat remount and keeps Send disabled", async ({ page }) => {
	await openChatComposer(page);
	await page.getByTestId("chat-input").fill("Wait for my image");
	await page.evaluate(() => {
		const original = window.createImageBitmap.bind(window);
		const gate = new Promise<void>((resolve) => {
			window.__releaseDraftImageDecode = resolve;
		});
		Object.defineProperty(window, "createImageBitmap", {
			configurable: true,
			value: async (image: ImageBitmapSource, options?: ImageBitmapOptions) => {
				await gate;
				return original(image, options);
			},
		});
	});
	await pastePng(page, 640, 480);
	await expect(page.getByTestId("composer-image-pending")).toHaveCount(1);
	await expect(page.getByTestId("chat-send")).toBeDisabled();
	const chat = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).dblclick();
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	await chat.getByRole("tab").click();
	await expect(page.getByTestId("composer-image-pending")).toHaveCount(1);
	await expect(page.getByTestId("chat-send")).toBeDisabled();
	await page.evaluate(() => window.__releaseDraftImageDecode?.());
	await expect(page.getByTestId("composer-image-pending")).toHaveCount(0);
	await expect(page.getByTestId("composer-image")).toHaveAttribute("data-width", "640");
	await expect(page.getByTestId("chat-send")).toBeEnabled();
});

test("an accepted composer submission clears its image draft across remounts", async ({ page }) => {
	await openChatComposer(page);
	await page.getByTestId("chat-input").fill("My image draft");
	await pastePng(page, 640, 480);
	await expect(page.getByTestId("composer-image")).toHaveCount(1);
	await expect(page.getByTestId("chat-send")).toBeEnabled();
	await page.getByTestId("chat-send").click();
	await expectComposerText(page.getByTestId("chat-input"), "");
	await expect(page.getByTestId("composer-image")).toHaveCount(0);
	const chat = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await revealWorkbenchTool(page, "files");
	await page.getByTestId("file-node").filter({ hasText: "README.md" }).dblclick();
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	await chat.getByRole("tab").click();
	await expectComposerText(page.getByTestId("chat-input"), "");
	await expect(page.getByTestId("composer-image")).toHaveCount(0);
});
