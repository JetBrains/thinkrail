import { expect, type Page, test } from "@playwright/test";
import type { AppConfig, ThinkingLevel } from "@thinkrail/contracts";
import {
	closeSettings,
	expandModelGroup,
	keepComposerFull,
	openWorkspaceChat,
	revealModelGroups,
} from "./fixtures/app";
import { expectComposerText } from "./fixtures/composer";
import { connectCentral, openProviders, waitForCentralState } from "./fixtures/jbcentral";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const CENTRAL_OPTION = '[data-testid="model-option"][data-model-id="e2e-central-model"]';

async function withHostWire<T>(page: Page, run: (wire: E2eWire) => Promise<T>): Promise<T> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		return await run(wire);
	} finally {
		wire.close();
	}
}

async function readConfig(page: Page): Promise<AppConfig> {
	return withHostWire(page, (wire) => wire.request("settings.update", { config: {} }));
}

async function openFreshChat(page: Page): Promise<void> {
	const chatTabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	const previousChatCount = await chatTabs.count();
	await page.getByTestId("new-chat").first().click();
	await expect(chatTabs).toHaveCount(previousChatCount + 1);
}

/** The Central chat's level as the host holds it — optimistic pill text may run ahead of pi's echo. */
async function hostLevel(page: Page, workspaceId: string): Promise<ThinkingLevel | undefined> {
	const sessions = await withHostWire(page, (wire) =>
		wire.request("session.list", { workspaceId }),
	);
	return sessions.find((session) => session.model?.id === "e2e-central-model")?.thinkingLevel;
}

async function connectFixtureProvider(page: Page): Promise<void> {
	await openProviders(page);
	await waitForCentralState(page, "supported");
	await connectCentral(page);
	await waitForCentralState(page, "configured");
	await closeSettings(page);
}

async function disconnectFixtureProvider(page: Page): Promise<void> {
	await openProviders(page);
	await page.getByTestId("jetbrains-disconnect").click();
	await waitForCentralState(page, "supported");
	await closeSettings(page);
}

test("the composer pill stars a favorite, records it as recent, and saves the pair as default", async ({
	page,
}) => {
	await keepComposerFull(page);
	const workspace = await openWorkspaceChat(page);
	const before = await readConfig(page);

	try {
		await connectFixtureProvider(page);
		await openFreshChat(page);
		const pill = page.getByTestId("model-selector").last();
		await pill.click();
		await expect(
			page.getByRole("combobox", {
				name: "Search models… (append a level: opus high)",
				exact: true,
			}),
		).toBeVisible();
		await revealModelGroups(page);
		// Provider groups start collapsed unless they hold the chat's current model.
		await expandModelGroup(page, "e2e-central");
		const option = page.locator(CENTRAL_OPTION).first();
		await expect(option).toBeVisible();
		await expect(option).toContainText("quota");
		await expect(page.getByTestId("thinking-section")).toBeVisible();
		await shot(page.getByTestId("chat-composer"), "model-picker", "composer-pill");
		await shot(
			page.locator("[data-radix-popper-content-wrapper]").first(),
			"model-picker",
			"popover",
		);

		await option.locator('[data-testid="model-favorite-toggle"]').click();
		await expect
			.poll(async () => (await readConfig(page)).favoriteModels.map((m) => m.id))
			.toEqual(["e2e-central-model"]);
		await expect(page.locator("[cmdk-group-heading]", { hasText: "Pinned" })).toBeVisible();
		await option.click();
		await expect(pill).toContainText("Synthetic JetBrains AI model");
		await page.keyboard.press("Escape");
		await pill.click();
		await expect(page.getByTestId("model-show-all")).toBeVisible();
		await expect(option).toHaveAttribute("aria-selected", "true");

		await expect(page.getByTestId("thinking-section")).toContainText(
			"Synthetic JetBrains AI model",
		);
		await expect
			.poll(async () => (await readConfig(page)).recentModels[0]?.id)
			.toBe("e2e-central-model");

		const high = page.locator('[data-testid="thinking-option"][data-level="high"]');
		await expect(high).toBeVisible();
		await high.click();
		await expect(high).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByTestId("thinking-selector").last()).toContainText("high");
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("high");
		const slider = page.getByTestId("thinking-slider");
		await slider.focus();
		await page.keyboard.press("ArrowLeft");
		await expect(page.getByTestId("thinking-selector").last()).toContainText("medium");
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("medium");
		await expect(slider).toHaveAttribute("aria-valuetext", "medium");
		await high.click();
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("high");
		await shot(
			page.locator("[data-radix-popper-content-wrapper]").first(),
			"model-picker",
			"popover-after",
		);
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("model-option")).toHaveCount(0);

		await pill.click();
		await page.getByTestId("model-set-default").click();
		await expect
			.poll(() => readConfig(page))
			.toMatchObject({
				defaultModel: { provider: "e2e-central", id: "e2e-central-model" },
				defaultEffort: "high",
			});
		await expect(page.getByTestId("model-set-default")).toHaveAttribute("data-default", "true");
		const reset = page.getByTestId("thinking-reset");
		await expect(reset).toHaveCount(0);
		await slider.focus();
		await page.keyboard.press("ArrowLeft");
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("medium");
		await expect(reset).toContainText("reset to high");
		await reset.click();
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("high");
		await expect(reset).toHaveCount(0);
		await page.keyboard.press("Escape");

		await pill.click();
		await page
			.locator(CENTRAL_OPTION)
			.first()
			.locator('[data-testid="model-favorite-toggle"]')
			.click();
		await expect.poll(async () => (await readConfig(page)).favoriteModels).toEqual([]);
		await page.keyboard.press("Escape");
		await disconnectFixtureProvider(page);
	} finally {
		await withHostWire(page, (wire) =>
			wire.request("settings.update", {
				config: {
					favoriteModels: before.favoriteModels,
					defaultModel: before.defaultModel ?? null,
					defaultEffort: before.defaultEffort ?? null,
				},
			}),
		);
	}
});

test("the island's model bubble draws the chosen effort on its frame", async ({ page }) => {
	const workspace = await openWorkspaceChat(page);
	const before = await readConfig(page);
	try {
		await connectFixtureProvider(page);
		await openFreshChat(page);
		const input = page.getByTestId("chat-input").last();
		await input.evaluate((element) => (element as HTMLElement).blur());
		await expect(page.getByTestId("chat-composer").last()).toHaveAttribute(
			"data-collapsed",
			"true",
		);
		const bubble = page.getByTestId("model-bubble").last();
		await bubble.click();
		await revealModelGroups(page);
		await expandModelGroup(page, "e2e-central");
		await page.locator(CENTRAL_OPTION).first().click();
		await expect(bubble).toHaveAttribute("aria-label", /^Synthetic JetBrains AI model · /);
		await page.locator('[data-testid="thinking-option"][data-level="off"]').click();
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("off");
		await page.keyboard.press("Escape");
		await expect(bubble).toHaveAttribute("aria-label", "Synthetic JetBrains AI model · off");
		await expect(bubble.getByTestId("effort-frame")).toHaveCount(0);
		await expect(bubble.getByTestId("effort-ring")).toHaveCount(0);
		await bubble.click();
		await page.locator('[data-testid="thinking-option"][data-level="high"]').click();
		await expect.poll(() => hostLevel(page, workspace.id)).toBe("high");
		await page.keyboard.press("Escape");

		const frame = bubble.getByTestId("effort-frame");
		await expect(frame).toBeVisible();
		await expect(frame).toHaveAttribute("data-level", "high");
		await expect(bubble.getByTestId("effort-ring")).toHaveCount(0);
		const [buttonBox, frameBox] = await Promise.all([bubble.boundingBox(), frame.boundingBox()]);
		expect(frameBox?.width).toBe((buttonBox?.width ?? 0) - 2);
		await shot(bubble, "model-picker", "island-effort-frame");
		await disconnectFixtureProvider(page);
	} finally {
		await withHostWire(page, (wire) =>
			wire.request("settings.update", {
				config: {
					defaultModel: before.defaultModel ?? null,
					defaultEffort: before.defaultEffort ?? null,
				},
			}),
		);
	}
});

test("/model opens the picker with the typed search instead of sending a message", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.fill("/model synthetic");
	await input.press("Enter");
	await expect(page.locator("[cmdk-input]")).toHaveValue("synthetic");
	await expectComposerText(input, "");
	const composer = page.getByTestId("chat-composer");
	await expect(composer).toHaveAttribute("data-collapsed", "false");
	const trigger = await page.getByTestId("model-selector").boundingBox();
	const picker = await page.locator("[cmdk-input]").boundingBox();
	if (!trigger || !picker) throw new Error("the picker and its trigger were not measurable");
	expect(Math.abs(picker.x - trigger.x)).toBeLessThan(40);
	await page.keyboard.press("Escape");
	await expect(page.locator("[cmdk-input]")).toHaveCount(0);
	await expect(composer).toHaveAttribute("data-collapsed", "true");
});

test("the new-workspace dialog follows the host default until a model is picked explicitly", async ({
	page,
}) => {
	await openWorkspaceChat(page);
	try {
		await connectFixtureProvider(page);
		await page.getByTestId("add-workspace").first().click();
		const dialog = page.getByTestId("new-workspace-dialog");
		await expect(dialog).toBeVisible();
		const pill = dialog.getByTestId("model-selector");
		await expect(pill).toContainText("Default");
		const resolved = await withHostWire(page, (wire) => wire.request("model.default", {}));
		if (!resolved.model) throw new Error("The fixture host resolved no default model");
		await expect(pill).toContainText(resolved.model.name);
		await expect(dialog.getByTestId("thinking-selector")).toContainText(resolved.thinkingLevel);

		await pill.click();
		const defaultRow = page.getByTestId("model-option-default");
		await expect(defaultRow).toContainText("Follows Settings → Models");
		const showAll = page.getByTestId("model-show-all");
		if ((await showAll.count()) > 0) await showAll.click();
		await expandModelGroup(page, "e2e-central");
		await page.locator(CENTRAL_OPTION).first().click();
		await expect(pill).not.toContainText("Default");
		await expect(pill).toContainText("Synthetic JetBrains AI model");
		await expect(page.getByTestId("thinking-section")).toBeVisible();

		await page.getByTestId("model-option-default").click();
		await expect(pill).toContainText("Default");
		await dialog.getByTestId("ws-target-default").click();
		await page.getByTestId("create-workspace").click();
		await expect(dialog).toBeHidden();
		const chatPill = page.getByTestId("model-selector").last();
		await expect(chatPill).toContainText(resolved.model.name);
		await expect(chatPill).not.toContainText("Synthetic JetBrains AI model");
		await disconnectFixtureProvider(page);
	} finally {
		await withHostWire(page, (wire) =>
			wire.request("settings.update", { config: { favoriteModels: [] } }),
		);
	}
});
