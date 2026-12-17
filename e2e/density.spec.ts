import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	closeSettings,
	createWorkspaceViaDialog,
	enterDefaultWorkspace,
	expandAllRoutineGroups,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	openWorkspaceChat,
	revealWorkbenchTool,
} from "./fixtures/app";
import { commitFile } from "./fixtures/git";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const BASE_TS = 1_700_950_000_000;
const CHAT = "Density probe";

interface Geometry {
	treeRow: number;
	editorTab: number;
	activityStep: number;
	toolCard: number;
	menuItem: number;
}

// The editor tab sits one pixel under its header strip's border.
const EXPECTED: Record<"-2" | "0" | "2", Geometry> = {
	"-2": { treeRow: 20, editorTab: 25, activityStep: 16, toolCard: 20, menuItem: 22 },
	"0": { treeRow: 22, editorTab: 27, activityStep: 20, toolCard: 24, menuItem: 26 },
	"2": { treeRow: 26, editorTab: 31, activityStep: 24, toolCard: 28, menuItem: 30 },
};
const SETTINGS_ROW_HEIGHT = { "-2": 22, "0": 26, "2": 30 } as const;

function seedChat() {
	const call = (n: number, name: string, args: Record<string, string>) => [
		{
			role: "assistant" as const,
			provider: "anthropic",
			model: "claude-sonnet-4-5",
			content: [{ type: "toolCall" as const, id: `${name}-${n}`, name, arguments: args }],
			stopReason: "toolUse" as const,
			timestamp: BASE_TS + 1_000 + n * 10,
		},
		{
			role: "toolResult" as const,
			toolCallId: `${name}-${n}`,
			toolName: name,
			content: [{ type: "text" as const, text: "ok" }],
			isError: false,
			timestamp: BASE_TS + 1_005 + n * 10,
		},
	];
	return seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [
			{ role: "user", text: "Check the row heights.", timestamp: BASE_TS },
			...call(0, "read", { path: "README.md" }),
			...call(1, "grep", { pattern: "row", path: "." }),
			...call(2, "bash", { command: "bun test" }),
			...call(3, "open_project", { repository: "./elsewhere" }),
			{ role: "assistant", text: "Rows checked.", timestamp: BASE_TS + 2_000 },
		],
	});
}

async function height(locator: Locator): Promise<number> {
	await expect(locator).toBeVisible();
	const box = await locator.boundingBox();
	return Math.round((box?.height ?? 0) * 10) / 10;
}

async function workbenchGeometry(page: Page): Promise<Geometry> {
	await expect(page.getByTestId("tool-card-toggle")).toHaveCount(1);
	await expect(page.getByTestId("activity-group").first()).toBeVisible();
	await expandAllRoutineGroups(page);
	const geometry = {
		treeRow: await height(page.getByTestId("spec-node").first()),
		editorTab: await height(page.locator('[data-testid="editor-tab"][data-kind="chat"]').first()),
		activityStep: await height(page.getByTestId("activity-step-toggle").first()),
		toolCard: await height(page.getByTestId("tool-card-toggle").first()),
		menuItem: 0,
	};
	await page.getByTestId("workspace-item").first().click({ button: "right" });
	geometry.menuItem = await height(page.getByRole("menuitem").first());
	await page.keyboard.press("Escape");
	await expect(page.getByRole("menuitem")).toHaveCount(0);
	return geometry;
}

async function densityAttribute(page: Page): Promise<string | null> {
	return page.evaluate(() => document.documentElement.getAttribute("data-density"));
}

test("the Density slider moves every row role together and is remembered per client", async ({
	page,
}) => {
	test.setTimeout(90_000);
	await page.setViewportSize({ width: 1440, height: 900 });
	await openFixtureProject(page);
	const session = seedChat();
	try {
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, CHAT);

		expect(await densityAttribute(page)).toBeNull();
		expect(await workbenchGeometry(page)).toEqual(EXPECTED["0"]);
		await shot(page, "density", "workbench-default");

		const dialog = await openSettingsSection(page, "appearance");
		const slider = dialog.getByTestId("density-input");
		const value = dialog.getByTestId("density-value");
		const reset = dialog.getByTestId("settings-reset-density");
		await expect(value).toHaveText("Default");
		await expect(reset).toHaveCount(0);
		expect(await height(dialog.getByTestId("settings-nav-appearance"))).toBe(
			SETTINGS_ROW_HEIGHT["0"],
		);
		expect(await height(dialog.getByTestId("theme-option-dark"))).toBe(SETTINGS_ROW_HEIGHT["0"]);
		await shot(dialog, "density", "appearance-default");

		await slider.focus();
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowLeft");
		await expect(value).toHaveText("−2");
		await expect(slider).toHaveValue("-2");
		await expect(reset).toBeVisible();
		expect(await densityAttribute(page)).toBe("-2");
		expect(await height(dialog.getByTestId("settings-nav-appearance"))).toBe(
			SETTINGS_ROW_HEIGHT["-2"],
		);
		expect(await height(dialog.getByTestId("theme-option-dark"))).toBe(SETTINGS_ROW_HEIGHT["-2"]);
		await shot(dialog, "density", "appearance-denser");
		await closeSettings(page);
		expect(await workbenchGeometry(page)).toEqual(EXPECTED["-2"]);
		await shot(page, "density", "workbench-denser");

		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		expect(await densityAttribute(page)).toBe("-2");
		await openPersistedChat(page, CHAT);
		expect(await workbenchGeometry(page)).toEqual(EXPECTED["-2"]);

		await openSettingsSection(page, "appearance");
		await expect(value).toHaveText("−2");
		await reset.click();
		await expect(value).toHaveText("Default");
		expect(await densityAttribute(page)).toBeNull();

		await slider.focus();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await expect(value).toHaveText("+2");
		expect(await densityAttribute(page)).toBe("2");
		expect(await height(dialog.getByTestId("theme-option-dark"))).toBe(SETTINGS_ROW_HEIGHT["2"]);
		await closeSettings(page);
		expect(await workbenchGeometry(page)).toEqual(EXPECTED["2"]);
		await shot(page, "density", "workbench-roomier");
	} finally {
		rmSync(session.path, { force: true });
	}
});

test("in a narrow window the track keeps its place and width while a drag changes the value", async ({
	page,
}) => {
	await page.setViewportSize({ width: 320, height: 700 });
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const value = dialog.getByTestId("density-value");
	await slider.scrollIntoViewIfNeeded();
	const before = await slider.boundingBox();
	if (!before) throw new Error("the Density slider has no box");
	const left = before.x + 2;
	const y = before.y + before.height / 2;
	await page.mouse.move(left, y);
	await page.mouse.down();
	await expect(value).toHaveText("−2");
	const during = await slider.boundingBox();
	expect(during?.x).toBe(before.x);
	expect(during?.width).toBe(before.width);
	await page.mouse.move(left + 1, y);
	await page.mouse.up();
	await expect(value).toHaveText("−2");
	await expect(dialog.getByTestId("settings-reset-density")).toBeVisible();
});

test("at phone width in a language with long captions both sliders keep a usable track", async ({
	page,
	baseURL,
}) => {
	if (!baseURL) throw new Error("The locale switch needs the isolated host URL");
	await page.setViewportSize({ width: 320, height: 700 });
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("settings.update", { config: { locale: "ru" } });
		await expect(page.locator("html")).toHaveAttribute("lang", "ru");
		const dialog = await openSettingsSection(page, "appearance");
		const density = dialog.getByTestId("density-input");
		await density.scrollIntoViewIfNeeded();
		expect((await density.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(96);
		const box = await density.boundingBox();
		if (!box) throw new Error("the Density slider has no box");
		await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
		await expect(dialog.getByTestId("density-value")).toHaveText("+2");
		await openSettingsSection(page, "text");
		const weight = dialog.getByTestId("font-weight-input");
		await weight.scrollIntoViewIfNeeded();
		expect((await weight.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(96);
	} finally {
		await wire.request("settings.update", { config: { locale: "system" } });
		wire.close();
	}
});

test("at phone width in Spanish with the wide code face the slider captions wrap instead of overflowing", async ({
	page,
	baseURL,
}) => {
	if (!baseURL) throw new Error("The locale switch needs the isolated host URL");
	await page.setViewportSize({ width: 320, height: 700 });
	await openFixtureProject(page);
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("settings.update", {
			config: { locale: "es", interfaceFont: { family: { builtin: "code" }, fallbacks: [] } },
		});
		await expect(page.locator("html")).toHaveAttribute("lang", "es");
		const dialog = await openSettingsSection(page, "appearance");
		const density = dialog.getByTestId("density-input");
		await density.scrollIntoViewIfNeeded();
		const overflow = await density.evaluate((input) => {
			let scroller = input.parentElement;
			while (scroller && getComputedStyle(scroller).overflowY === "visible")
				scroller = scroller.parentElement;
			if (!scroller) throw new Error("the Density slider has no scrolling ancestor");
			const edge = scroller.getBoundingClientRect().right;
			const scale = input.closest("div.flex-wrap");
			const beyond = [...(scale?.querySelectorAll("span") ?? [])]
				.filter((span) => span.getBoundingClientRect().right > edge + 0.5)
				.map((span) => span.textContent);
			return { beyond, wider: scroller.scrollWidth - scroller.clientWidth };
		});
		expect(overflow).toEqual({ beyond: [], wider: 0 });
		expect((await density.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(96);
	} finally {
		await wire.request("settings.update", {
			config: { locale: "system", interfaceFont: { family: null, fallbacks: [] } },
		});
		wire.close();
	}
});

test("a keyboard step or page keeps the focused slider in view while the settings above it reflow", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1200, height: 500 });
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	await slider.evaluate((input: HTMLElement) => {
		input.scrollIntoView({ block: "end" });
		input.focus({ preventScroll: true });
	});
	await expect(slider).toBeInViewport();
	for (const [key, expected] of [
		["ArrowRight", "+1"],
		["PageUp", "+2"],
	] as const) {
		await page.keyboard.press(key);
		await expect(dialog.getByTestId("density-value")).toHaveText(expected);
		await expect(slider).toBeFocused();
		await expect(slider).toBeInViewport();
	}
});

test("a pointer drag moves only the thumb and the value; the density applies on release", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const value = dialog.getByTestId("density-value");
	const html = page.locator("html");
	await slider.focus();
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await expect(html).toHaveAttribute("data-density", "-2");
	await page.getByTestId("settings-scroller").evaluate((scroller) => {
		scroller.scrollTop = 0;
	});
	const settledBox = async () => {
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
		);
		const box = await slider.boundingBox();
		if (!box) throw new Error("the Density slider has no box");
		return box;
	};
	const start = await settledBox();
	const y = start.y + start.height / 2;
	await page.mouse.move(start.x + 2, y);
	await page.mouse.down();
	for (const [fraction, expected] of [
		[0.5, "Default"],
		[1, "+2"],
	] as const) {
		await page.mouse.move(start.x + 2 + (start.width - 4) * fraction, y, { steps: 3 });
		await expect(value).toHaveText(expected);
		await expect(html).toHaveAttribute("data-density", "-2");
		expect(Math.abs((await settledBox()).y - start.y)).toBeLessThanOrEqual(1);
	}
	await page.mouse.up();
	await expect(html).toHaveAttribute("data-density", "2");
	await expect(value).toHaveText("+2");
	await expect(slider).toBeInViewport();
});

test("a drag is committed only by its own release: Tab mid-drag waits, a cancelled touch discards", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const value = dialog.getByTestId("density-value");
	const html = page.locator("html");
	await slider.scrollIntoViewIfNeeded();
	const box = await slider.boundingBox();
	if (!box) throw new Error("the Density slider has no box");
	const y = box.y + box.height / 2;

	await page.mouse.move(box.x + box.width - 2, y);
	await page.mouse.down();
	await expect(value).toHaveText("+2");
	await page.keyboard.press("Tab");
	await expect(value).toHaveText("+2");
	expect(await html.getAttribute("data-density")).toBeNull();
	await page.mouse.up();
	await expect(html).toHaveAttribute("data-density", "2");

	await dialog.getByTestId("settings-reset-density").click();
	await expect(value).toHaveText("Default");
	await slider.scrollIntoViewIfNeeded();
	const again = await slider.boundingBox();
	if (!again) throw new Error("the Density slider has no box");
	await page.evaluate(() => {
		window.addEventListener(
			"pointerdown",
			(event) => {
				Reflect.set(window, "__densityPointerId", event.pointerId);
			},
			{ capture: true, once: true },
		);
	});
	await page.mouse.move(again.x + 2, again.y + again.height / 2);
	await page.mouse.down();
	await expect(value).toHaveText("−2");
	const pointerId = await page.evaluate(() => Number(Reflect.get(window, "__densityPointerId")));
	await slider.dispatchEvent("pointercancel", { pointerId, isPrimary: true });
	await expect(value).toHaveText("Default");
	await page.mouse.up();
	await page.keyboard.press("Shift");
	await expect(value).toHaveText("Default");
	expect(await html.getAttribute("data-density")).toBeNull();
});

test("only the pointer that started a drag ends it; a right press released elsewhere leaves keys working", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const value = dialog.getByTestId("density-value");
	const html = page.locator("html");
	await slider.scrollIntoViewIfNeeded();
	const box = await slider.boundingBox();
	if (!box) throw new Error("the Density slider has no box");
	const y = box.y + box.height / 2;

	await page.mouse.move(box.x + box.width - 2, y);
	await page.mouse.down();
	await expect(value).toHaveText("+2");
	for (const type of ["pointerdown", "pointerup"]) {
		await slider.dispatchEvent(type, { pointerId: 99, isPrimary: false, button: 0 });
	}
	await expect(value).toHaveText("+2");
	expect(await html.getAttribute("data-density")).toBeNull();
	await page.mouse.up();
	await expect(html).toHaveAttribute("data-density", "2");

	await dialog.getByTestId("settings-reset-density").click();
	await expect(html).not.toHaveAttribute("data-density", /./);
	await slider.scrollIntoViewIfNeeded();
	const range = await slider.boundingBox();
	if (!range) throw new Error("the Density slider has no box");
	const middle = { x: range.x + range.width / 2, y: range.y + range.height / 2 };
	expect(
		await page.evaluate(
			({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-testid") ?? null,
			middle,
		),
	).toBe("density-input");
	await page.evaluate(() => {
		window.addEventListener("contextmenu", (event) => event.preventDefault(), {
			capture: true,
			once: true,
		});
	});
	await page.mouse.move(middle.x, middle.y);
	await page.mouse.down({ button: "right" });
	await page.mouse.move(middle.x - 200, middle.y - 200);
	await page.mouse.up({ button: "right" });
	await expect(value).toHaveText("Default");
	await slider.focus();
	await page.keyboard.press("ArrowRight");
	await expect(value).toHaveText("+1");
	await expect(html).toHaveAttribute("data-density", "1");
});

test("a second finger's touch edits and commits on its own release while another finger rests", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const html = page.locator("html");
	await slider.scrollIntoViewIfNeeded();
	const box = await slider.boundingBox();
	if (!box) throw new Error("the Density slider has no box");
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
	const y = box.y + box.height / 2;
	const panel = await dialog.boundingBox();
	if (!panel) throw new Error("the Settings dialog has no box");
	const resting = { x: panel.x + panel.width - 40, y: panel.y + panel.height - 20, id: 0 };
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [resting] });
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [resting, { x: box.x + box.width / 2, y, id: 1 }],
	});
	for (const fraction of [0.7, 0.9, 1]) {
		await cdp.send("Input.dispatchTouchEvent", {
			type: "touchMove",
			touchPoints: [resting, { x: box.x + (box.width - 2) * fraction, y, id: 1 }],
		});
	}
	await expect(dialog.getByTestId("density-value")).toHaveText("+2");
	expect(await html.getAttribute("data-density")).toBeNull();
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [{ x: box.x + box.width - 2, y, id: 1 }],
	});
	await expect(html).toHaveAttribute("data-density", "2");
	await expect(dialog.getByTestId("density-value")).toHaveText("+2");
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [resting] });
});

test("a Text weight drag abandoned by leaving the window restores the saved weight without saving", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "text");
	const slider = dialog.getByTestId("font-weight-input");
	const value = dialog.getByTestId("font-weight-value");
	const offset = () =>
		page.evaluate(() =>
			getComputedStyle(document.documentElement).getPropertyValue("--tr-font-weight-offset").trim(),
		);
	const saved = await offset();
	await slider.scrollIntoViewIfNeeded();
	const box = await slider.boundingBox();
	if (!box) throw new Error("the Text weight slider has no box");
	const y = box.y + box.height / 2;
	await page.mouse.move(box.x + box.width / 2, y);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width - 2, y, { steps: 3 });
	await expect(value).not.toHaveText("Default");
	await page.evaluate(() => window.dispatchEvent(new Event("blur")));
	await expect(value).toHaveText("Default");
	await page.mouse.up();
	await page.keyboard.press("Shift");
	await expect(value).toHaveText("Default");
	expect(await offset()).toBe(saved);
});

test("a mouse chord that starts outside the slider applies when its last button is released, not on a tap elsewhere", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const slider = dialog.getByTestId("density-input");
	const html = page.locator("html");
	await slider.scrollIntoViewIfNeeded();
	const box = await slider.boundingBox();
	const heading = await dialog.getByRole("heading", { name: "Appearance" }).boundingBox();
	if (!box || !heading) throw new Error("the Density slider or the page heading has no box");
	const y = box.y + box.height / 2;
	await page.mouse.move(heading.x + heading.width + 40, heading.y + heading.height / 2);
	await page.mouse.down({ button: "middle" });
	await page.mouse.move(box.x + box.width - 2, y, { steps: 3 });
	await page.mouse.down({ button: "left" });
	await expect(dialog.getByTestId("density-value")).toHaveText("+2");
	await page.mouse.up({ button: "left" });
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
	await page.evaluate(() => {
		window.addEventListener(
			"click",
			() => {
				document.body.dataset.densityAtTap = document.documentElement.dataset.density ?? "none";
			},
			{ capture: true, once: true },
		);
	});
	const panel = await dialog.boundingBox();
	if (!panel) throw new Error("the Settings dialog has no box");
	const tap = { x: panel.x + panel.width - 40, y: panel.y + panel.height - 20 };
	await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [tap] });
	await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await expect(page.locator("body")).toHaveAttribute("data-density-at-tap", "none");
	await page.mouse.up({ button: "middle" });
	await expect(html).toHaveAttribute("data-density", "2");
});

async function adjustLikeAssistiveTech(slider: Locator, value: number): Promise<void> {
	await slider.evaluate((input, next) => {
		if (!(input instanceof HTMLInputElement)) throw new Error("not an input");
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
			input,
			String(next),
		);
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	}, value);
}

test("an assistive-tech adjustment, which sends only input and change, applies and saves", async ({
	page,
}) => {
	await openFixtureProject(page);
	const dialog = await openSettingsSection(page, "appearance");
	const density = dialog.getByTestId("density-input");
	await density.scrollIntoViewIfNeeded();
	await adjustLikeAssistiveTech(density, 1);
	await expect(page.locator("html")).toHaveAttribute("data-density", "1");
	await expect(dialog.getByTestId("density-value")).toHaveText("+1");
	await openSettingsSection(page, "text");
	const weight = dialog.getByTestId("font-weight-input");
	await weight.scrollIntoViewIfNeeded();
	await adjustLikeAssistiveTech(weight, 20);
	await expect(dialog.getByTestId("font-weight-value")).toHaveText("+20");
	await openSettingsSection(page, "appearance");
	await openSettingsSection(page, "text");
	await expect(dialog.getByTestId("font-weight-value")).toHaveText("+20");
	await expect
		.poll(() =>
			page.evaluate(() =>
				getComputedStyle(document.documentElement)
					.getPropertyValue("--tr-font-weight-offset")
					.trim(),
			),
		)
		.toBe("20");
	await adjustLikeAssistiveTech(weight, 0);
	await expect(dialog.getByTestId("font-weight-value")).toHaveText("Default");
	await openSettingsSection(page, "appearance");
	await dialog.getByTestId("settings-reset-density").click();
});

test("a two-line menu item keeps its inset at every stop, while one-line items follow the menu role", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	commitFile(
		workspace.worktreePath,
		"DENSITY.md",
		"two-line menu fixture\n",
		"add a density fixture",
	);
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("changes-scope-trigger").click();
	const commit = page.getByTestId("changes-scope-commit").first();
	const single = page.getByTestId("changes-scope-uncommitted");
	await expect(commit).toBeVisible();
	for (const density of [null, "-2", "2"]) {
		const geometry = await commit.evaluate((item, stop) => {
			const root = document.documentElement;
			if (stop === null) delete root.dataset.density;
			else root.dataset.density = stop;
			const text = item.querySelector("span.flex-col");
			const lines = [...(text?.children ?? [])].reduce(
				(sum, line) => sum + line.getBoundingClientRect().height,
				0,
			);
			return Math.round((item.getBoundingClientRect().height - lines) * 10) / 10;
		}, density);
		expect(geometry, `stop ${density ?? 0}`).toBe(8);
		const { height, role } = await single.evaluate((item) => {
			const probe = document.createElement("div");
			probe.style.height = "var(--menu-row-height)";
			document.body.append(probe);
			const menuRow = probe.getBoundingClientRect().height;
			probe.remove();
			return { height: item.getBoundingClientRect().height, role: menuRow };
		});
		expect(height, `one-line item at stop ${density ?? 0}`).toBe(role);
	}
	await page.evaluate(() => delete document.documentElement.dataset.density);
	await page.keyboard.press("Escape");
});

test("a text button in a header strip leaves room for its outside focus ring at every stop", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	writeFileSync(join(workspace.worktreePath, "README.md"), "# sample-project\n\nring room\n");
	await revealWorkbenchTool(page, "changes");
	await page.getByTestId("change-item").filter({ hasText: "README.md" }).click();
	const viewed = page.getByTestId("changes-section-viewed").first();
	await expect(viewed).toBeVisible();
	for (const density of [null, "-2", "2"]) {
		const room = await viewed.evaluate((button, stop) => {
			const root = document.documentElement;
			if (stop === null) delete root.dataset.density;
			else root.dataset.density = stop;
			const strip = button.parentElement?.closest(".h-panel-header-row");
			if (!strip) throw new Error("the Viewed button is not in a header strip");
			const inner = strip.getBoundingClientRect();
			const own = button.getBoundingClientRect();
			const border = Number.parseFloat(getComputedStyle(strip).borderBottomWidth);
			return Math.min(own.top - inner.top, inner.bottom - border - own.bottom);
		}, density);
		expect(room, `stop ${density ?? 0}`).toBeGreaterThanOrEqual(2);
	}
	await page.evaluate(() => delete document.documentElement.dataset.density);
});

async function roleHeight(page: Page, role: string): Promise<number> {
	return page.evaluate((name) => {
		const probe = document.createElement("div");
		probe.style.height = `var(${name})`;
		document.body.append(probe);
		const height = probe.getBoundingClientRect().height;
		probe.remove();
		return height;
	}, role);
}

async function setStop(page: Page, stop: string | null): Promise<void> {
	await page.evaluate((value) => {
		const root = document.documentElement;
		if (value === null) delete root.dataset.density;
		else root.dataset.density = value;
	}, stop);
}

test("one- and two-line pane rows and Settings one-line rows sit on their family role at every stop", async ({
	page,
}) => {
	await openFixtureProject(page);
	const twoLine = page
		.getByTestId("workspace-item")
		.filter({ has: page.getByTestId("workspace-branch") });
	await expect(twoLine.first()).toBeVisible();
	const height = (locator: Locator) =>
		locator.evaluate((element) => element.getBoundingClientRect().height);
	for (const stop of [null, "-2", "2"]) {
		await setStop(page, stop);
		expect(await height(twoLine.first()), `two-line at ${stop ?? 0}`).toBeCloseTo(
			await roleHeight(page, "--panel-two-line-row-height"),
			1,
		);
	}
	await setStop(page, null);
	await openSettingsSection(page, "keyboard");
	const area = page.getByTestId("keybinding-group").first();
	await area.click();
	await expect(area).toHaveAttribute("aria-expanded", "true");
	const entry = page
		.locator('[data-testid="keybinding-row"]:not([data-custom])')
		.filter({ hasNot: page.getByTestId("keybinding-conflict") })
		.first();
	for (const stop of [null, "-2", "2"]) {
		await setStop(page, stop);
		const menu = await roleHeight(page, "--menu-row-height");
		expect(await height(area), `area at ${stop ?? 0}`).toBeCloseTo(menu, 1);
		expect(await height(entry), `entry at ${stop ?? 0}`).toBeCloseTo(menu, 1);
	}
	await setStop(page, null);
});

test("the slash menu keeps the keyboard's choice in view when it wraps to a row below the fold", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 550 });
	await openWorkspaceChat(page);
	await setStop(page, "2");
	const input = page.getByTestId("chat-input");
	await input.fill("/");
	const menu = page.getByTestId("slash-menu");
	const rows = menu.getByTestId("slash-command");
	await expect(rows.first()).toBeVisible();
	expect(await menu.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
	await input.press("ArrowUp");
	await expect
		.poll(() =>
			rows.last().evaluate((row) => {
				const own = row.getBoundingClientRect();
				const frame = row.parentElement?.getBoundingClientRect();
				return (
					frame !== undefined && own.top >= frame.top - 0.5 && own.bottom <= frame.bottom + 0.5
				);
			}),
		)
		.toBe(true);
	await setStop(page, null);
});

test("Settings search finds Density by the words people use for it", async ({ page }) => {
	await openFixtureProject(page);
	await openSettingsSection(page, "chat");
	const field = page.getByTestId("settings-search");
	for (const query of ["density", "compact", "row height"]) {
		await field.fill(query);
		await expect(
			page.locator('[data-testid="settings-search-result"][data-result-id="density"]'),
		).toBeVisible();
	}
});
