import { rmSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	enterDefaultWorkspace,
	keepComposerFull,
	openFixtureProject,
	openWorkspaceChat,
	pressPlatformShortcut,
} from "./fixtures/app";
import {
	composerHighlights,
	composerText,
	copyComposer,
	expectComposerText,
	pasteIntoComposer,
	setComposerSelection,
} from "./fixtures/composer";
import { gitAs } from "./fixtures/git";
import { type FakeGhScenario, githubOrigin, writeGhScenario } from "./fixtures/github";
import { E2E_FIXTURE_REPO, E2E_GH_SCENARIO } from "./fixtures/paths";

function captureSentPrompts(page: Page): string[] {
	const prompts: string[] = [];
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			try {
				const request = JSON.parse(typeof payload === "string" ? payload : payload.toString()) as {
					method?: unknown;
					params?: { text?: unknown };
				};
				if (request.method === "session.prompt" && typeof request.params?.text === "string") {
					prompts.push(request.params.text);
				}
			} catch {}
		});
	});
	return prompts;
}

async function openComposer(page: Page): Promise<{ input: Locator; prompts: string[] }> {
	const prompts = captureSentPrompts(page);
	await keepComposerFull(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.click();
	return { input, prompts };
}

const mention = (page: Page, path: string) =>
	page.getByTestId("mention-item").filter({ hasText: new RegExp(`^${path}$`) });

async function switchView(page: Page, view: "rich" | "raw"): Promise<void> {
	await page.getByTestId(`composer-view-${view}`).click();
	await expect(page.getByTestId(`composer-view-${view}`)).toHaveAttribute("aria-pressed", "true");
}

test("a file mention shows the file name and sends and copies the full path", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("Read @styles/CO");
	await expect(mention(page, "styles/COLOR.md")).toBeVisible();
	await page.keyboard.press("Enter");

	await expect(input.locator("[data-chip-trigger]")).toHaveText("@COLOR.md");
	await expectComposerText(input, "Read @styles/COLOR.md ");
	expect((await copyComposer(input))["text/plain"]).toBe("Read @styles/COLOR.md ");

	await page.keyboard.press("ArrowRight");
	await page.keyboard.type("please");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["Read @styles/COLOR.md please"]);
	await expectComposerText(input, "");
});

test("picking a folder drills into it, and a chip click re-picks or opens the file", async ({
	page,
}) => {
	const { input } = await openComposer(page);

	await page.keyboard.type("See @sty");
	await expect(mention(page, "styles")).toBeVisible();
	await page.keyboard.press("Enter");
	await expectComposerText(input, "See @styles/");
	await expect(mention(page, "styles/COLOR.md")).toBeVisible();
	await page.keyboard.press("Enter");
	await expectComposerText(input, "See @styles/COLOR.md ");

	const chip = input.locator('[data-chip-trigger="@"]');
	await chip.click();
	await expect(page.getByTestId("mention-menu")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("mention-menu")).toHaveCount(0);

	await chip.click({ modifiers: ["ControlOrMeta"] });
	await expect(page.locator('[data-testid="editor-tab"]', { hasText: "COLOR.md" })).toBeVisible();
});

test("Rich hides Markdown markers and shows bullets; Raw shows the exact source", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("Make **this** bold and *that* italic");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("- one");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("two");
	const source = "Make **this** bold and *that* italic\n- one\n- two";
	await expectComposerText(input, source);
	await expect(input.locator(".font-bold")).toHaveText("this");
	await expect(input.locator(".prompt-area-md-marker").first()).toHaveCSS("font-size", "0px");
	await expect(input.locator(".prompt-area-list-bullet")).toHaveCount(2);

	await switchView(page, "raw");
	await expect(input.locator("[data-md]")).toHaveCount(0);
	await expect(input).toContainText("- one");
	await expectComposerText(input, source);

	await switchView(page, "rich");
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([source]);
});

test("Raw expands chips to their source and Rich restores them unless Raw was edited", async ({
	page,
}) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("Open @styles/CO");
	await expect(mention(page, "styles/COLOR.md")).toBeVisible();
	await page.keyboard.press("Enter");
	const chips = input.locator("[data-chip-trigger]");
	await expect(chips).toHaveCount(1);

	await switchView(page, "raw");
	await expect(chips).toHaveCount(0);
	await expect(input).toContainText("@styles/COLOR.md");
	await switchView(page, "rich");
	await expect(chips).toHaveCount(1);

	await switchView(page, "raw");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.type("now");
	await switchView(page, "rich");
	await expect(chips).toHaveCount(0);
	await expectComposerText(input, "Open @styles/COLOR.md now");

	await page.reload();
	await expect(page.getByTestId("composer-view-rich")).toHaveAttribute("aria-pressed", "true");
	await switchView(page, "raw");
	await page.reload();
	await expect(page.getByTestId("composer-view-raw")).toHaveAttribute("aria-pressed", "true");
});

test("switching views while a chip's menu is open never lets a pick land on the wrong text", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);
	await page.keyboard.type("@READ");
	await expect(mention(page, "README.md")).toBeVisible();
	await page.keyboard.press("Enter");
	await page.keyboard.type("summarize this");
	await input.locator('[data-chip-trigger="@"]').click();
	await expect(page.getByTestId("mention-menu")).toBeVisible();

	await switchView(page, "raw");
	await expect(page.getByTestId("mention-menu")).toHaveCount(0);
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual(["@README.md summarize this"]);
});

test("Raw keeps a pasted • list and turns copied chips into their source", async ({ page }) => {
	const { input, prompts } = await openComposer(page);
	await page.keyboard.type("Open @styles/CO");
	await expect(mention(page, "styles/COLOR.md")).toBeVisible();
	await page.keyboard.press("Enter");
	const copied = await copyComposer(input);
	await page.keyboard.press("Backspace");

	await switchView(page, "raw");
	await pressPlatformShortcut(page, "a");
	await page.keyboard.press("Backspace");
	await pasteIntoComposer(input, copied);
	await expect(input.locator("[data-chip-trigger]")).toHaveCount(0);
	await expectComposerText(input, "Open @styles/COLOR.md ");

	await pressPlatformShortcut(page, "a");
	await page.keyboard.press("Backspace");
	await pasteIntoComposer(input, { "text/plain": "• from Slack\n  • nested" });
	await expectComposerText(input, "• from Slack\n  • nested");
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual(["• from Slack\n  • nested"]);
});

test("Esc dismisses only the @ token it was pressed on", async ({ page }) => {
	await openComposer(page);
	await page.keyboard.type("@");
	await expect(page.getByTestId("mention-menu")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("mention-menu")).toHaveCount(0);
	await page.keyboard.type(" and @");
	await expect(page.getByTestId("mention-menu")).toBeVisible();
});

test("Rich paste takes the richest flavour; Raw pastes text/plain literally", async ({ page }) => {
	const { input } = await openComposer(page);
	const flavours = {
		"text/markdown": "Area \\(x^2\\) and **bold**",
		"text/html": "<p>Area <b>x</b></p>",
		"text/plain": "Area \\(x^2\\) and $$\\frac{a}{b}$$\r\n- one\r\n\tcode()",
	};

	await pasteIntoComposer(input, flavours);
	await expectComposerText(input, "Area (x^2) and **bold**");
	await pressPlatformShortcut(page, "a");
	await page.keyboard.press("Backspace");

	await switchView(page, "raw");
	await pasteIntoComposer(input, flavours);
	await expectComposerText(input, "Area \\(x^2\\) and $$\\frac{a}{b}$$\n- one\n\tcode()");
});

test("a long paste collapses into a chip that sends the full text and expands on click", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);
	const log = Array.from({ length: 12 }, (_, line) => `line ${line + 1}`).join("\n");

	await page.keyboard.type("Look at ");
	await pasteIntoComposer(input, { "text/plain": log });
	const chip = input.locator('[data-chip-trigger="¶"]');
	await expect(chip).toHaveText("¶ Pasted · 12 lines");
	await expectComposerText(input, `Look at ${log}`);

	await chip.click();
	await expect(chip).toHaveCount(0);
	await expectComposerText(input, `Look at ${log}`);

	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([`Look at ${log}`]);
});

test("a multi-line paste right after a link or on a heading keeps its line breaks", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("See https://example.com/run/1");
	await expect(input.locator("a")).toHaveCount(1);
	await pasteIntoComposer(input, { "text/plain": "\nline 1\nline 2" });
	await expectComposerText(input, "See https://example.com/run/1\nline 1\nline 2");

	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("## Plan");
	await pasteIntoComposer(input, { "text/plain": " A\nB" });
	const sent = "See https://example.com/run/1\nline 1\nline 2\n## Plan A\nB";
	await expectComposerText(input, sent);
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual([sent]);
});

test("⇧⌘B wraps the selection in bold and unwraps it again", async ({ page }) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("make this loud");
	await setComposerSelection(input, 5, 9);
	await pressPlatformShortcut(page, "Shift+B");
	await expectComposerText(input, "make **this** loud");
	await expect(input.locator(".font-bold")).toHaveText("this");
	await pressPlatformShortcut(page, "Shift+B");
	await expectComposerText(input, "make this loud");
});

test("Rich tints code spans and Markdown link text, and ⌘/Ctrl+click opens the link", async ({
	page,
}) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("run `bun test` and read [the docs](https://example.com/guide) ");
	await expect
		.poll(() => composerHighlights(page))
		.toEqual({ "composer-code": ["`bun test`"], "composer-link": ["the docs"] });

	const point = await input.evaluate(() => {
		const highlight = CSS.highlights.get("composer-link");
		const range = highlight ? [...highlight][0] : undefined;
		if (!(range instanceof Range)) throw new Error("link highlight missing");
		const rect = range.getBoundingClientRect();
		return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
	});
	const popup = page.waitForEvent("popup");
	await page.keyboard.down("ControlOrMeta");
	await page.mouse.click(point.x, point.y);
	await page.keyboard.up("ControlOrMeta");
	expect((await popup).url()).toContain("example.com/guide");

	await switchView(page, "raw");
	await expect.poll(() => composerHighlights(page)).toEqual({});
});

test("⌘/Ctrl+click on a link opens it", async ({ page }) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("See https://example.com/docs ");
	const popup = page.waitForEvent("popup");
	await input.locator("a").click({ modifiers: ["ControlOrMeta"] });
	expect((await popup).url()).toContain("example.com/docs");
});

test("a picked slash command becomes a chip that sends its text", async ({ page }) => {
	const { input } = await openComposer(page);

	await page.keyboard.type("/compa");
	await expect(page.getByTestId("slash-menu")).toBeVisible();
	await page.keyboard.press("Enter");
	await expect(input.locator('[data-chip-trigger="/"]')).toHaveText("/compact");
	await page.keyboard.type("keep the plan");
	await expectComposerText(input, "/compact keep the plan");
});

function trackReferenceAnswers(page: Page): { answers: number } {
	const pending = new Set<string>();
	const seen = { answers: 0 };
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			const frame = JSON.parse(String(payload)) as { id?: string; method?: string };
			if (frame.method === "pr.references" && frame.id) pending.add(frame.id);
		});
		socket.on("framereceived", ({ payload }) => {
			const frame = JSON.parse(String(payload)) as { id?: string };
			if (frame.id && pending.delete(frame.id)) seen.answers += 1;
		});
	});
	return seen;
}

async function watchReferenceMenu(page: Page): Promise<() => Promise<boolean>> {
	await page.evaluate(() => {
		const flag = window as unknown as { referenceMenuSeen: boolean };
		flag.referenceMenuSeen = false;
		new MutationObserver(() => {
			if (document.querySelector('[data-testid="reference-menu"]')) flag.referenceMenuSeen = true;
		}).observe(document.body, { childList: true, subtree: true });
	});
	return () =>
		page.evaluate(() => (window as unknown as { referenceMenuSeen: boolean }).referenceMenuSeen);
}

async function openGithubChat(page: Page, repository: string, scenario: FakeGhScenario) {
	await openFixtureProject(page);
	const origin = githubOrigin(E2E_FIXTURE_REPO, repository);
	writeGhScenario(scenario);
	gitAs(E2E_FIXTURE_REPO, "push", "-q", "origin", "HEAD:refs/heads/main");
	await enterDefaultWorkspace(page);
	await page.getByTestId("new-chat").first().click();
	const input = page.getByTestId("chat-input");
	await input.click();
	return { input, origin };
}

const reference = (page: Page) => page.getByTestId("reference-item");

test("# lists issues and pull requests in any state, by words or number, and sends links", async ({
	page,
}, testInfo) => {
	const prompts = captureSentPrompts(page);
	const repository = `acme/refs-${testInfo.project.name}-${Date.now()}`;
	const { input, origin } = await openGithubChat(page, repository, {
		prs: [
			{
				number: 42,
				headRefName: "feature-42",
				state: "OPEN",
				title: "Make settings searchable",
				updatedAt: "2026-03-03T00:00:00Z",
			},
			{
				number: 41,
				headRefName: "feature-41",
				state: "MERGED",
				title: "Add search",
				updatedAt: "2026-03-01T00:00:00Z",
			},
		],
		issues: [
			{ number: 7, title: "Settings crash on start", updatedAt: "2026-03-02T00:00:00Z" },
			{
				number: 3,
				title: "Dark mode for settings",
				state: "CLOSED",
				stateReason: "NOT_PLANNED",
				updatedAt: "2026-02-01T00:00:00Z",
			},
		],
	});
	try {
		await page.keyboard.type("Compare #");
		await expect
			.poll(() => reference(page).evaluateAll((rows) => rows.map((row) => row.dataset.state)))
			.toEqual(["pull-open", "issue-open", "pull-merged", "issue-not-planned"]);
		await page.keyboard.type("sett");
		await expect(reference(page)).toHaveText([
			"#42Make settings searchable",
			"#7Settings crash on start",
			"#3Dark mode for settings",
		]);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(input.locator('[data-chip-trigger="#"]')).toHaveText("#7 Settings crash on start");
		await expect(page.getByTestId("reference-menu")).toHaveCount(0);
		await page.keyboard.type("and #4");
		await expect(reference(page)).toHaveText(["#42Make settings searchable", "#41Add search"]);
		await page.keyboard.type("1");
		await page.keyboard.press("Tab");
		await expect(input.locator('[data-chip-trigger="#"]').nth(1)).toHaveText("#41 Add search");
		await page.keyboard.press("Enter");
		await expect
			.poll(() => prompts)
			.toEqual([
				`Compare https://github.com/${repository}/issues/7 and https://github.com/${repository}/pull/41 `,
			]);
	} finally {
		origin.dispose();
	}
});

test("the # menu never opens for an empty answer, and a failed answer offers Retry", async ({
	page,
}, testInfo) => {
	const repository = `acme/refs-empty-${testInfo.project.name}-${Date.now()}`;
	const references = trackReferenceAnswers(page);
	const { input, origin } = await openGithubChat(page, repository, { prs: [] });
	try {
		const menuSeen = await watchReferenceMenu(page);
		await page.keyboard.type("see #");
		await expect.poll(() => references.answers).toBeGreaterThan(0);
		await page.keyboard.type("zz");
		await expect.poll(() => references.answers).toBeGreaterThan(1);
		expect(await menuSeen()).toBe(false);
		await expectComposerText(input, "see #zz");

		rmSync(E2E_GH_SCENARIO, { force: true });
		await page.keyboard.type(" #typo");
		const unavailable = page.getByTestId("reference-unavailable");
		await expect(unavailable).toHaveAttribute("data-reason", "failed");
		writeGhScenario({ prs: [], issues: [{ number: 5, title: "Typo in README" }] });
		await page.getByTestId("reference-retry").click();
		await expect(reference(page)).toHaveText(["#5Typo in README"]);
	} finally {
		origin.dispose();
	}
});

test("template slots are highlighted on the real text with the Highlight API", async ({ page }) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("/rena");
	await page.locator('[data-testid="slash-command"][data-source="prompt"]').first().click();
	await expectComposerText(input, /^Rename ⟨name⟩ and update every ⟨name⟩ reference\.\s*$/);
	await expect
		.poll(() => composerHighlights(page))
		.toEqual({
			"composer-slot-active": ["⟨name⟩"],
			"composer-slot-unfilled": ["⟨name⟩"],
		});
	await page.keyboard.press("Escape");
	await expect.poll(() => composerHighlights(page)).toEqual({});
});

test("without a GitHub project # never opens a menu and Enter sends it", async ({ page }) => {
	const references = trackReferenceAnswers(page);
	const { input, prompts } = await openComposer(page);
	const menuSeen = await watchReferenceMenu(page);
	await page.keyboard.type("see #");
	await expect.poll(() => references.answers).toBeGreaterThan(0);
	expect(await menuSeen()).toBe(false);
	await expectComposerText(input, "see #");
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual(["see #"]);
});

test("Expand field grows the composer to the chat's height and a send restores it", async ({
	page,
}) => {
	const { input, prompts } = await openComposer(page);
	const composer = page.getByTestId("chat-composer");
	const expand = page.getByTestId("composer-expand");
	await page.keyboard.type("a long plan");

	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "true");
	await expect(expand).toHaveAttribute("aria-pressed", "true");
	await expect(input).toBeFocused();
	const chat = await page.getByTestId("chat-view").boundingBox();
	const field = await input.boundingBox();
	expect(field && chat ? field.height / chat.height : 0).toBeGreaterThan(0.6);
	await page.keyboard.type(" more");
	await expectComposerText(input, "a long plan more");

	await expand.click();
	await expect(composer).toHaveAttribute("data-maximized", "false");
	expect((await input.boundingBox())?.height ?? 999).toBeLessThan(80);

	await expand.click();
	await input.press("Enter");
	await expect.poll(() => prompts).toEqual(["a long plan more"]);
	await expect(composer).toHaveAttribute("data-maximized", "false");
});

test("spaces typed into the idle one-line island stay ordinary spaces", async ({ page }) => {
	const prompts = captureSentPrompts(page);
	await openWorkspaceChat(page);
	const input = page.getByTestId("chat-input");
	await input.click();
	await expect(page.getByTestId("chat-composer")).toHaveAttribute("data-collapsed", "true");
	await page.keyboard.type("/skill:x  y ");
	await expectComposerText(input, "/skill:x  y ");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["/skill:x  y "]);
});

test("Enter before the @ results arrive sends the typed text", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("ping @READ");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["ping @READ"]);
	await expectComposerText(input, "");
	await expect(page.getByTestId("mention-menu")).toHaveCount(0);
});

test("undo and redo step through typed bursts", async ({ page }) => {
	const { input } = await openComposer(page);

	await page.keyboard.type("alpha");
	await expect.poll(() => composerText(input)).toBe("alpha");
	await page.waitForTimeout(800);
	await page.keyboard.type(" beta");
	await expectComposerText(input, "alpha beta");
	await pressPlatformShortcut(page, "z");
	await expectComposerText(input, "alpha");
	await pressPlatformShortcut(page, "Shift+z");
	await expectComposerText(input, "alpha beta");
});

test("an IME-owned Enter neither sends nor inserts", async ({ page }) => {
	const { input, prompts } = await openComposer(page);
	await page.keyboard.type("ni hao");

	for (const state of [
		{ isComposing: true, keyCode: 13 },
		{ isComposing: false, keyCode: 229 },
	]) {
		const prevented = await input.evaluate((field, keyboard) => {
			const event = new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				key: "Enter",
				code: "Enter",
				isComposing: keyboard.isComposing,
			});
			Object.defineProperty(event, "keyCode", { value: keyboard.keyCode });
			field.dispatchEvent(event);
			return event.defaultPrevented;
		}, state);
		expect(prevented).toBe(false);
		await expectComposerText(input, "ni hao");
	}
	expect(prompts).toEqual([]);
});

test("↑ recalls a sent prompt into the empty field", async ({ page }) => {
	const { input, prompts } = await openComposer(page);

	await page.keyboard.type("first prompt");
	await page.keyboard.press("Enter");
	await expect.poll(() => prompts).toEqual(["first prompt"]);
	await expectComposerText(input, "");
	await page.keyboard.press("ArrowUp");
	await expectComposerText(input, "first prompt");
});

test("a draft with a file chip survives switching chats as the same text", async ({ page }) => {
	const { input } = await openComposer(page);
	await page.keyboard.type("Keep @styles/CO");
	await expect(mention(page, "styles/COLOR.md")).toBeVisible();
	await page.keyboard.press("Enter");
	await page.keyboard.type("in mind");
	await expectComposerText(input, "Keep @styles/COLOR.md in mind");

	const tabs = page.locator('[data-testid="editor-tab"][data-kind="chat"]');
	await page.getByTestId("new-chat").first().click();
	await expect(tabs).toHaveCount(2);
	await expectComposerText(input, "");
	await tabs.first().click();
	await expectComposerText(input, "Keep @styles/COLOR.md in mind");
});
