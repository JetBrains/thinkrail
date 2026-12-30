import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Workspace } from "@thinkrail/contracts";
import {
	closeSettings,
	defaultWorkspaceRow,
	enterDefaultWorkspace,
	hideAuxiliaryWorkbench,
	keysPattern,
	loadPersistedWorkspaces,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
	pressPlatformShortcut,
} from "./fixtures/app";
import { resetKeybindings, setKeybindings } from "./fixtures/keybindings";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import {
	CONTEXT_SESSIONS,
	EXPORT_SESSIONS,
	INSIGHTS_SESSIONS,
	PLAN_SESSIONS,
	PLANTED_SECRET,
	RECENT_SESSION,
	REPEAT_SESSION,
	SEQUENCE_MODELS,
	SEQUENCE_SESSIONS,
	STATS_SESSIONS,
	seedContextSession,
	seedExportSessions,
	seedExternalCwdSessions,
	seedInsightsSessions,
	seedPlanSessions,
	seedRecentSession,
	seedRepeatSession,
	seedSequenceSessions,
	seedStatsSessions,
	seedTimelineSessions,
	seedWorkspaceSession,
	TIMELINE_SESSIONS,
} from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const INSIGHTS = "session-insights";
const PANEL_COMMAND = "command:view.extension.session-insights.sessions";
const EXTENSION_TAB = '[data-testid="editor-tab"][data-kind="extension"]';

async function defaultWorkspace(): Promise<Workspace> {
	const repo = realpathSync(E2E_FIXTURE_REPO);
	let found: Workspace | undefined;
	await expect
		.poll(() => {
			found = loadPersistedWorkspaces().find(
				(workspace) => workspace.kind === "default" && workspace.worktreePath === repo,
			);
			return found !== undefined;
		})
		.toBe(true);
	if (!found) throw new Error("no Default workspace was persisted");
	return found;
}

/** The workspace's one Insights hub tab. */
function hubTab(page: Page): Locator {
	return page.locator(EXTENSION_TAB, { hasText: /^Insights$/ });
}

/** A session or comparison moved out of the hub into a tab of its own, "Insights: <name>". */
function ownTab(page: Page, name: string): Locator {
	return page.locator(EXTENSION_TAB, { hasText: `Insights: ${name}` });
}

/**
 * Refreshes the hub until its index is ready and the list holds exactly `rows` (session ids): the
 * host's index may still list the previous test's sessions.
 */
async function expectListed(panel: Locator, rows: readonly string[]): Promise<void> {
	let attempt = 0;
	await expect(async () => {
		if (attempt++ > 0) await panel.getByTestId("session-insights-refresh").click();
		await expect(panel.getByTestId("session-insights-index")).toHaveAttribute(
			"data-phase",
			"ready",
			{ timeout: 1_000 },
		);
		await expect(panel.getByTestId("session-insights-row")).toHaveCount(rows.length, {
			timeout: 1_000,
		});
		for (const id of rows) await expect(insightsRow(panel, id)).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 15_000 });
}

/** Opens the hub from the palette and checks that it lands on the Overview. */
async function openHub(page: Page): Promise<Locator> {
	await pressPlatformShortcut(page, "k");
	const palette = page.getByTestId("search-palette");
	await expect(palette).toBeVisible();
	await page.getByTestId("search-input").fill(">insights");
	const command = palette.locator(`[data-testid="search-row"][data-item-id="${PANEL_COMMAND}"]`);
	await expect(command).toContainText("Open Insights");
	await command.click();
	await expect(palette).toBeHidden();
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	const panel = page.getByTestId("session-insights-panel");
	await expect(panel.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
	return panel;
}

/** Opens the hub from the palette, which lands on the Overview, then shows Sessions and waits for exactly `rows` there. */
async function openInsightsPanel(
	page: Page,
	{ rows }: { rows: readonly string[] },
): Promise<Locator> {
	const panel = await openHub(page);
	await showProject(panel, "sessions");
	await expectListed(panel, rows);
	return panel;
}

const INSIGHTS_ROWS = [
	INSIGHTS_SESSIONS.priced.id,
	INSIGHTS_SESSIONS.unpriced.id,
	INSIGHTS_SESSIONS.delegating.id,
];
const STATS_ROWS = [STATS_SESSIONS.first.id, STATS_SESSIONS.second.id, STATS_SESSIONS.bridge.id];
const SEQUENCE_ROWS = [...SEQUENCE_SESSIONS.sonnet, ...SEQUENCE_SESSIONS.gpt].map(
	(session) => session.id,
);

/** Opens the palette on `query` and returns its Insights row (absent while the extension is off). */
async function paletteRow(page: Page, query: string): Promise<Locator> {
	await pressPlatformShortcut(page, "k");
	const palette = page.getByTestId("search-palette");
	await expect(palette).toBeVisible();
	await page.getByTestId("search-input").fill(query);
	return palette.locator(`[data-testid="search-row"][data-item-id="${PANEL_COMMAND}"]`);
}

/** Escape clears a typed query before it closes the palette. */
async function closePalette(page: Page): Promise<void> {
	await page.getByTestId("search-input").fill("");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("search-palette")).toBeHidden();
}

function restoredChatTab(page: Page, sessionId: string): Locator {
	return page.locator(
		`[data-testid="editor-tab"][data-kind="chat"][data-session-id="${sessionId}"]`,
	);
}

function insightsRow(panel: Locator, sessionId: string): Locator {
	return panel.locator(`[data-testid="session-insights-row"][data-session-id="${sessionId}"]`);
}

/** A session under the hub's *Open sessions*. */
function openSession(scope: Locator, sessionId: string): Locator {
	return scope.locator(`[data-testid="hub-nav-session"][data-session-id="${sessionId}"]`);
}

/** A pair under the hub's *Comparisons*. */
function comparison(scope: Locator, a: string, b: string): Locator {
	return scope.locator(`[data-testid="hub-nav-compare"][data-a="${a}"][data-b="${b}"]`);
}

/** The hub shows this open session: its item marked, its view mounted. */
async function expectShown(panel: Locator, sessionId: string): Promise<Locator> {
	await expect(openSession(panel, sessionId)).toHaveAttribute("data-shown", "true");
	const session = panel.getByTestId("session-insights-session");
	await expect(session).toHaveAttribute("data-session-id", sessionId);
	return session;
}

/** *Open analysis* on a list row: the session is added to the hub's *Open sessions* and shown. */
async function openAnalysis(panel: Locator, sessionId: string): Promise<Locator> {
	await insightsRow(panel, sessionId).getByTestId("session-insights-open-analysis").click();
	return expectShown(panel, sessionId);
}

async function expectSection(panel: Locator, section: string): Promise<void> {
	await expect(
		panel.getByTestId("hub-nav").getByTestId(`hub-nav-section-${section}`),
	).toHaveAttribute("aria-current", "page");
	await expect(panel.getByTestId("session-insights-section-body")).toHaveAttribute(
		"data-section",
		section,
	);
}

/** Picks one of the shown session's sections nested under it in the navigation. */
async function showSection(panel: Locator, section: string): Promise<void> {
	await panel.getByTestId("hub-nav").getByTestId(`hub-nav-section-${section}`).click();
	await expectSection(panel, section);
}

/** Picks one of the project's views in the navigation. */
async function showProject(panel: Locator, view: string): Promise<void> {
	const item = panel.getByTestId(`hub-nav-${view}`);
	await item.click();
	await expect(item).toHaveAttribute("aria-current", "page");
}

async function expectBadges(scope: Locator, origins: readonly string[]): Promise<void> {
	const badges = scope.getByTestId("session-insights-badge");
	await expect(badges).toHaveCount(origins.length);
	for (const [index, origin] of origins.entries())
		await expect(badges.nth(index)).toHaveAttribute("data-origin", origin);
}

const FIGURE_COLUMNS = ["start", "active", "tokens", "cost", "calls", "errors", "subagents"];

async function expectFiguresUncut(row: Locator): Promise<void> {
	for (const column of FIGURE_COLUMNS) {
		const cut = await row.getByTestId(`session-insights-${column}`).evaluate((cell) => {
			const box = cell.getBoundingClientRect();
			return [...cell.querySelectorAll("span")]
				.filter((span) => {
					const style = getComputedStyle(span);
					if (style.position === "absolute") return false;
					const rect = span.getBoundingClientRect();
					const ellipsized =
						style.textOverflow === "ellipsis" && span.scrollWidth > span.clientWidth;
					return ellipsized || rect.left < box.left - 0.5 || rect.right > box.right + 0.5;
				})
				.map((span) => span.textContent);
		});
		expect(cut, `${column} figures cut off`).toEqual([]);
	}
}

async function expectHeadersInPanel(panel: Locator): Promise<void> {
	const layout = await panel.getByTestId("session-insights-table").evaluate((table) => {
		const scroller = table.parentElement;
		if (!scroller) throw new Error("the table has no scroll container");
		const view = scroller.getBoundingClientRect();
		const right = view.left + scroller.clientWidth;
		const headers = [...table.querySelectorAll("thead th")];
		return {
			count: headers.length,
			sideways: scroller.scrollWidth - scroller.clientWidth,
			outside: headers
				.filter((th) => {
					const rect = th.getBoundingClientRect();
					return rect.left < view.left - 0.5 || rect.right > right + 0.5;
				})
				.map((th) => th.textContent),
			cut: headers
				.filter((th) => {
					const box = th.getBoundingClientRect();
					return [th, ...th.querySelectorAll("button, span")].some((part) => {
						const rect = part.getBoundingClientRect();
						const ellipsized =
							getComputedStyle(part).textOverflow === "ellipsis" &&
							part.scrollWidth > part.clientWidth;
						return ellipsized || rect.left < box.left - 0.5 || rect.right > box.right + 0.5;
					});
				})
				.map((th) => th.textContent),
		};
	});
	expect(layout.count, "one header per column").toBe(10);
	expect(layout.sideways, "the table scrolls sideways").toBeLessThanOrEqual(0);
	expect(layout.outside, "headers outside the panel").toEqual([]);
	expect(layout.cut, "headers cut off").toEqual([]);
}

async function moveAwayTo(page: Page, target: Locator): Promise<void> {
	const box = await target.boundingBox();
	if (!box) throw new Error("the pointer target is not laid out");
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
}

async function setInsightsEnabled(page: Page, enabled: boolean): Promise<void> {
	await openSettingsSection(page, "extensions");
	const toggle = page.getByTestId("extension-toggle-session-insights");
	if ((await toggle.getAttribute("data-active")) !== String(enabled)) await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", String(enabled));
	await closeSettings(page);
}

interface FindingsCountAnswer {
	count: number;
	remembered: boolean;
	at: number | null;
}

interface InsightsWire {
	/** Every `findings.count` answer the page received, in order. */
	readonly counts: FindingsCountAnswer[];
	/** While set, a `project.overview` answer says the scope's sessions are still being read. */
	reading: boolean;
}

interface WireFrame {
	id?: string;
	method?: string;
	ok?: boolean;
	params?: { extension?: unknown; method?: unknown };
	result?: Record<string, unknown> & { digests?: { ready: number; total: number } };
}

function wireFrame(message: string | Buffer): WireFrame | null {
	try {
		return JSON.parse(typeof message === "string" ? message : message.toString()) as WireFrame;
	} catch {
		return null;
	}
}

/**
 * Routes the page's wire, before the page loads: it records the `findings.count` answers and, while
 * `reading` is set, turns a complete `project.overview` answer into what a host still reading the scope's
 * sessions sends — no heavy part, one session short. The fixtures are small enough that the host reads
 * them within its first answer's budget, so the Overview's "Loading…" would otherwise never show.
 */
async function routeInsightsWire(page: Page): Promise<InsightsWire> {
	const wire: InsightsWire = { counts: [], reading: false };
	const asked = new Map<string, unknown>();
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = wireFrame(message);
			if (frame?.id && frame.method === "extension.query" && frame.params?.extension === INSIGHTS)
				asked.set(frame.id, frame.params.method);
			server.send(message);
		});
		server.onMessage((message) => {
			const frame = wireFrame(message);
			const method = frame?.id ? asked.get(frame.id) : undefined;
			if (frame?.id) asked.delete(frame.id);
			const result = frame?.ok ? frame.result : undefined;
			if (method === "findings.count" && result)
				wire.counts.push(result as unknown as FindingsCountAnswer);
			if (method === "project.overview" && wire.reading && result?.heavy && result.digests) {
				const digests = { ...result.digests, ready: Math.max(0, result.digests.total - 1) };
				browser.send(JSON.stringify({ ...frame, result: { ...result, heavy: null, digests } }));
				return;
			}
			browser.send(message);
		});
	});
	return wire;
}

/**
 * Switches Insights off over the host wire, clears its data folder and switches it back on: the next query
 * builds a fresh table, so no index, digest or remembered tally of an earlier test counts in this one.
 */
test.beforeEach(async ({ baseURL }) => {
	if (!baseURL) throw new Error("Insights tests reset the extension over the isolated host's wire");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		const { disabledExtensions } = await wire.request("settings.update", { config: {} });
		const others = disabledExtensions.filter((name) => name !== INSIGHTS);
		await wire.request("settings.update", {
			config: { disabledExtensions: [...others, INSIGHTS] },
		});
		rmSync(join(E2E_DATA_DIR, "extensions", INSIGHTS), { recursive: true, force: true });
		await wire.request("settings.update", { config: { disabledExtensions: others } });
	} finally {
		wire.close();
	}
});

test.afterEach(async ({ page }) => {
	if (page.isClosed()) return;
	await resetKeybindings(page);
	await setInsightsEnabled(page, true);
});

test("the palette opens Insights on Sessions, which lists the project's sessions with pi's figures and where each comes from", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedInsightsSessions(workspace);
	seedExternalCwdSessions();
	try {
		await enterDefaultWorkspace(page);
		await expect(restoredChatTab(page, INSIGHTS_SESSIONS.priced.id)).toBeVisible();
		const panel = await openInsightsPanel(page, { rows: INSIGHTS_ROWS });

		await expect(panel.getByTestId("hub-crumbs").locator("li")).toHaveText([
			"sample-project",
			"Sessions",
		]);
		await expect(panel.getByTestId("session-insights-group")).toHaveCount(0);
		await expect(panel.getByTestId("session-insights-count")).toHaveText("3 sessions");
		await expect(panel.getByTestId("session-insights-row").first()).toHaveAttribute(
			"data-session-id",
			INSIGHTS_SESSIONS.priced.id,
		);

		const priced = insightsRow(panel, INSIGHTS_SESSIONS.priced.id);
		await expect(priced).toHaveAttribute("data-workspace-state", "open");
		await expect(priced.getByTestId("session-insights-live")).toBeVisible();
		await expect(panel.getByTestId("session-insights-live")).toHaveCount(1);
		await expect(priced.getByTestId("session-insights-name")).toContainText(
			INSIGHTS_SESSIONS.priced.title,
		);
		await expect(priced.getByTestId("session-insights-tokens")).toHaveText("45.5K");
		await expect(priced.getByTestId("session-insights-cost")).toHaveText("$0.42");
		await expect(priced.getByTestId("session-insights-calls")).toHaveText("2");
		await expect(priced.getByTestId("session-insights-errors")).toHaveText("1 · 50%");
		await expect(priced.getByTestId("session-insights-subagents")).toHaveText("0");
		await expect(priced.getByTestId("session-insights-outcome")).toHaveText("—");
		await expect(priced.getByTestId("session-insights-active")).toContainText("1 min");
		await expectBadges(priced, ["approximated"]);
		await expectBadges(priced.getByTestId("session-insights-active"), ["approximated"]);

		const unpriced = insightsRow(panel, INSIGHTS_SESSIONS.unpriced.id);
		const unpricedCost = unpriced.getByTestId("session-insights-cost");
		await expect(unpricedCost).toContainText("$0");
		await expect(unpricedCost).toContainText("not recorded");
		await expect(unpricedCost).toContainText("8.9K tokens");
		await expect(unpriced.getByTestId("session-insights-tokens")).toHaveText("8.9K");
		await expect(unpriced.getByTestId("session-insights-errors")).toHaveText("0");
		await expectBadges(unpriced, ["approximated", "notRecorded"]);
		await expectBadges(unpricedCost, ["notRecorded"]);

		const delegating = insightsRow(panel, INSIGHTS_SESSIONS.delegating.id);
		await expect(delegating.getByTestId("session-insights-subagents")).toHaveText("1");
		await expect(delegating.getByTestId("session-insights-tokens")).toHaveText("1.8K");
		await expect(delegating.getByTestId("session-insights-cost")).toContainText("$0.07");
		await expect(delegating.getByTestId("session-insights-outside")).toHaveText(
			"+$0.25 subagents outside pi's total",
		);
		await expectBadges(delegating, ["approximated"]);

		for (const row of [priced, unpriced, delegating]) {
			await expectBadges(row.getByTestId("session-insights-tokens"), []);
			await expectBadges(row.getByTestId("session-insights-calls"), []);
			await expectFiguresUncut(row);
		}
		await expect(page.getByTestId("left-stack")).toHaveCount(0);
		await expect(page.getByTestId("right-stack")).toHaveCount(0);
		await expect(page.getByTestId("bottom-panel")).toHaveCount(0);
		await expect(panel).toHaveAttribute("data-layout", "wide");
		await expectHeadersInPanel(panel);
		await pressPlatformShortcut(page, "Shift+F12");
		await expect(page.getByTestId("left-stack")).toBeVisible();
		await expect(page.getByTestId("right-stack")).toBeVisible();
		await expect(page.getByTestId("bottom-panel")).toBeVisible();
		await expect(panel).toHaveAttribute("data-layout", "narrow");
		await expectHeadersInPanel(panel);
		await shot(page, "session-insights", "ready");

		await unpricedCost.getByRole("button").hover();
		const costFigure = page
			.locator('[data-testid="session-insights-figure"][data-metric="cost"]')
			.first();
		await expect(costFigure).toBeVisible();
		await expect(costFigure).toHaveAttribute("data-origin", "notRecorded");
		await expect(costFigure).toContainText("Not recorded");
		await expect(costFigure).toContainText("The session doesn't record this value");
		await expect(costFigure).toContainText("message[assistant].usage.cost.total");
		await shot(page, "session-insights", "tooltip-not-recorded");
		await moveAwayTo(page, panel.getByTestId("session-insights-count"));
		await expect(costFigure).toBeHidden();

		await priced.getByTestId("session-insights-tokens").getByRole("button").hover();
		const tokensFigure = page
			.locator('[data-testid="session-insights-figure"][data-metric="tokens"]')
			.first();
		await expect(tokensFigure).toBeVisible();
		await expect(tokensFigure).toHaveAttribute("data-origin", "recorded");
		await expect(tokensFigure).toContainText("Recorded by pi");
		await expect(tokensFigure).toContainText("45,500");
		await expect(tokensFigure).toContainText(
			"Input 14,000 · output 1,500 · cache read 28,000 · cache write 2,000",
		);
		await moveAwayTo(page, panel.getByTestId("session-insights-count"));
		await expect(tokensFigure).toBeHidden();
		await pressPlatformShortcut(page, "Shift+F12");
		await expect(page.getByTestId("left-stack")).toHaveCount(0);
		await expect(panel).toHaveAttribute("data-layout", "wide");

		await panel.getByTestId("session-insights-scope-all").click();
		await expect(panel.getByTestId("session-insights-row")).toHaveCount(5);
		await expect(panel.getByTestId("hub-crumbs").locator("li").first()).toHaveText("All projects");
		const groups = panel.getByTestId("session-insights-group");
		await expect(groups).toHaveCount(2);
		await expect(groups.nth(0)).toHaveAttribute("data-group", `project:${workspace.projectId}`);
		await expect(groups.nth(0)).toContainText("sample-project");
		await expect(groups.nth(0)).toContainText("3 sessions");
		await expect(groups.nth(1)).toHaveAttribute("data-group", "outside");
		await expect(groups.nth(1)).toContainText("Outside ThinkRail projects");
		await expect(groups.nth(1)).toContainText("2 sessions");
		await expect(
			insightsRow(panel, "e2e-fixture-deploy-docs").getByTestId("session-insights-open-chat"),
		).toHaveCount(0);
		await expect(
			insightsRow(panel, "e2e-fixture-deploy-docs").getByTestId("session-insights-name"),
		).toContainText("deploy the docs site");
		for (const id of ["e2e-fixture-deploy-docs", "e2e-fixture-dependency-pins"])
			await expectFiguresUncut(insightsRow(panel, id));
		await shot(panel, "session-insights", "all-projects");

		await panel.getByTestId("session-insights-scope-project").click();
		await expect(panel.getByTestId("session-insights-row")).toHaveCount(3);
		await expect(panel.getByTestId("session-insights-group")).toHaveCount(0);
		await hideAuxiliaryWorkbench(page);
		await expect(priced.getByTestId("session-insights-outcome")).toBeInViewport();
		await shot(panel, "session-insights", "ready-full-width");

		await unpriced.getByTestId("session-insights-open-chat").click();
		const openedTab = restoredChatTab(page, INSIGHTS_SESSIONS.unpriced.id);
		await expect(openedTab).toContainText(INSIGHTS_SESSIONS.unpriced.title);
		await expect(openedTab).toHaveAttribute("data-active", "true");
		await expect(
			page.locator('[data-testid="chat-message"][data-role="assistant"]', {
				hasText: "Three fixes and one new setting.",
			}),
		).toBeVisible();
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("turning Insights off in Settings swaps its open tab for the disabled placeholder and drops its palette row until it is back on", async ({
	page,
}) => {
	await openFixtureProject(page);
	const toggled = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Toggled insights session",
		messages: [{ role: "user", text: "list the open issues", timestamp: 1_731_100_000_000 }],
	});
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, toggled.id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: [toggled.id] });

	await setInsightsEnabled(page, false);
	const placeholder = page.getByTestId("extension-panel-disabled");
	await expect(placeholder).toBeVisible();
	await expect(placeholder).toContainText("This extension is turned off.");
	await expect(panel).toHaveCount(0);
	await placeholder.getByText("This extension is turned off.").click();
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await shot(page, "session-insights", "disabled");

	const offRow = await paletteRow(page, ">open");
	await expect(
		page.locator('[data-testid="search-row"][data-item-id="command:project.open"]'),
	).toBeVisible();
	await expect(offRow).toHaveCount(0);
	await closePalette(page);

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(placeholder).toBeVisible();
	await expect(panel).toHaveCount(0);

	await placeholder.getByRole("button", { name: "Open Settings" }).click();
	await expect(page.getByTestId("settings-extensions")).toBeVisible();
	const toggle = page.getByTestId("extension-toggle-session-insights");
	await expect(toggle).toHaveAttribute("data-active", "false");
	await toggle.click();
	await expect(toggle).toHaveAttribute("data-active", "true");
	await closeSettings(page);

	await expect(placeholder).toHaveCount(0);
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(1);
	await expect(panel.getByTestId("session-insights-name")).toContainText(
		"Toggled insights session",
	);
	await expect(await paletteRow(page, ">insights")).toContainText("Open Insights");
	await closePalette(page);
});

test("on Project Home the palette finds Insights by what it shows, enters the project folder and opens it there", async ({
	page,
}) => {
	await openFixtureProject(page);
	const command = await paletteRow(page, ">tokens");
	await expect(command).toContainText("Open Insights");
	await command.click();
	await expect(page.getByTestId("search-palette")).toBeHidden();
	await expect(page.getByTestId("session-insights-panel")).toBeVisible();
	await expect(page.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
	await expect(page.getByTestId("left-stack")).toHaveCount(0);
	await pressPlatformShortcut(page, "Shift+F12");
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
	await expect(hubTab(page)).toBeVisible();
	await expect(page.getByTestId("session-insights-panel")).toBeVisible();
});

const OVERVIEW_SHOTS = "session-insights/project-overview";
const OVERVIEW_ROWS = [
	RECENT_SESSION.id,
	STATS_SESSIONS.bridge.id,
	STATS_SESSIONS.second.id,
	STATS_SESSIONS.first.id,
];
const HEAVY_CARDS = ["findings", "hotspots", "patterns", "ab"] as const;
const CARD_VIEWS = ["findings", "sessions", "usage", "hotspots", "sequences", "ab"] as const;

/** Refreshes the hub until its Overview's recent sessions are exactly `rows`, newest first, from an index that is ready. */
async function expectRecent(panel: Locator, rows: readonly string[]): Promise<void> {
	const recent = panel.getByTestId("project-overview-session");
	let attempt = 0;
	await expect(async () => {
		if (attempt++ > 0) await panel.getByTestId("session-insights-refresh").click();
		await expect(panel.getByTestId("session-insights-index")).toHaveAttribute(
			"data-phase",
			"ready",
			{ timeout: 1_000 },
		);
		await expect(recent).toHaveCount(rows.length, { timeout: 1_000 });
		expect(
			await recent.evaluateAll((items) =>
				items.map((item) => item.getAttribute("data-session-id")),
			),
		).toEqual(rows);
	}).toPass({ timeout: 15_000 });
}

test("the hub lands on a project Overview whose recent sessions and usage show at once, whose other cards fill in once the sessions are read, and whose every card leads to its view", async ({
	page,
}) => {
	const wire = await routeInsightsWire(page);
	wire.reading = true;
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedStatsSessions(workspace);
	seedRecentSession(workspace);
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, RECENT_SESSION.id)).toBeVisible();
	const panel = await openHub(page);
	await expect(panel.getByTestId("hub-crumbs").locator("li")).toHaveText([
		"sample-project",
		"Overview",
	]);
	await expectRecent(panel, OVERVIEW_ROWS);

	const overview = panel.getByTestId("project-overview");
	await expect(overview).toHaveAttribute("data-heavy", "false");
	const recent = overview.getByTestId("project-overview-recent");
	const newest = recent.getByTestId("project-overview-session").first();
	await expect(newest.getByTestId("project-overview-open-session")).toContainText(
		RECENT_SESSION.title,
	);
	await expect(newest.getByTestId("project-overview-session-cost")).toHaveText("$0.12");
	const usage = overview.getByTestId("project-overview-usage");
	const headline = usage.getByTestId("project-overview-usage-headline");
	await expect(headline).toHaveText("$0.12last 30 days · 1 session · 5K tokens");
	await expect(usage.getByTestId("project-overview-usage-day")).toHaveCount(1);
	await expect(usage.getByTestId("project-overview-usage-total")).toContainText(
		/^All time: \$[\d.]+ · 4 sessions · [\d.]+K tokens/,
	);
	for (const card of HEAVY_CARDS)
		await expect(
			overview.getByTestId(`project-overview-${card}`).getByTestId("project-overview-reading"),
		).toHaveText("Loading… 3 of 4 sessions");
	await expect(overview.getByTestId("project-overview-status")).toHaveText(
		"Loading… 3 of 4 sessions",
	);
	await shot(panel, OVERVIEW_SHOTS, "loading");

	wire.reading = false;
	await expect(overview).toHaveAttribute("data-heavy", "true", { timeout: 10_000 });
	await expect(overview.getByTestId("project-overview-reading")).toHaveCount(0);
	await expect(overview.getByTestId("project-overview-status")).toHaveText("");
	const findings = overview.getByTestId("project-overview-findings");
	await expect(findings.getByTestId("project-overview-finding")).toHaveCount(3);
	const failing = findings.locator(
		'[data-testid="project-overview-finding"][data-rule="commandFailing"]',
	);
	await expect(failing).toContainText("“bun run lint” fails systematically");
	const hotspots = overview.getByTestId("project-overview-hotspots");
	const parser = hotspots.getByTestId("project-overview-hotspot").first();
	await expect(parser).toHaveAttribute("data-path", "src/parser.ts");
	await expect(parser.getByTestId("project-overview-hotspot-touches")).toHaveText("12");
	await expect(parser.getByTestId("project-overview-hotspot-rework")).toBeVisible();
	await expect(hotspots.getByTestId("project-overview-top-action")).toHaveAttribute(
		"data-action",
		"split",
	);
	const patterns = overview.getByTestId("project-overview-patterns");
	await expect(patterns.getByTestId("project-overview-transition")).toContainText(
		/^Most frequent step: .+ → .+, \d+% of what follows/,
	);
	await expect(patterns.getByTestId("project-overview-recovery")).toContainText(
		/^After a failed call: \d+% recover within 3 steps/,
	);
	const ab = overview.getByTestId("project-overview-ab");
	await expect(ab.getByTestId("project-overview-ab-slices")).toHaveText(
		"anthropic/claude-sonnet-4-5 (A, 3) vs claude-bridge/claude-sonnet-4-5 (B, 1)",
	);
	await expect(ab.getByTestId("project-overview-ab-verdict")).toHaveCount(2);
	await shot(panel, OVERVIEW_SHOTS, "ready");

	await headline.hover();
	const figure = page
		.locator('[data-testid="session-insights-figure"][data-metric="cost"]')
		.first();
	await expect(figure).toContainText("Counted by each session's start day");
	await shot(page, OVERVIEW_SHOTS, "usage-start-day");
	await moveAwayTo(page, recent);
	await expect(figure).toBeHidden();

	for (const view of CARD_VIEWS) {
		await overview.getByTestId(`project-overview-link-${view}`).click();
		await expect(panel.getByTestId(`hub-nav-${view}`)).toHaveAttribute("aria-current", "page");
		await showProject(panel, "overview");
		await expect(overview).toHaveAttribute("data-heavy", "true");
	}

	await failing.getByTestId("project-overview-finding-sessions").click();
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");
	await expect(panel.getByTestId("session-insights-filter")).toContainText(
		"“bun run lint” fails systematically · 2 sessions",
	);
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(2);
	await panel.getByTestId("session-insights-filter-clear").click();
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(4);

	await showProject(panel, "overview");
	await recent
		.locator(
			`[data-testid="project-overview-session"][data-session-id="${STATS_SESSIONS.second.id}"]`,
		)
		.getByTestId("project-overview-open-session")
		.click();
	await expectShown(panel, STATS_SESSIONS.second.id);
	await expect(openSession(panel, STATS_SESSIONS.second.id)).toHaveText(
		STATS_SESSIONS.second.title,
	);
});

test("the Overview of a project without sessions offers Show all projects, which shows every project's cards", async ({
	page,
}) => {
	await openFixtureProject(page);
	seedExternalCwdSessions();
	await enterDefaultWorkspace(page);
	const panel = await openHub(page);
	const empty = panel.getByTestId("project-overview-empty");
	await expect(empty).toContainText("No sessions in this project yet.");
	await expect(panel.getByTestId("project-overview")).toHaveCount(0);
	await shot(panel, OVERVIEW_SHOTS, "empty");

	await empty.getByRole("button", { name: "Show all projects" }).click();
	await expect(panel.getByTestId("session-insights-scope-all")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await expect(panel.getByTestId("hub-crumbs").locator("li")).toHaveText([
		"All projects",
		"Overview",
	]);
	const recent = panel.getByTestId("project-overview-session");
	await expect(recent).toHaveCount(2);
	await expect(recent.first()).toContainText("update dependency pins");
	await expect(panel.getByTestId("project-overview")).toHaveAttribute("data-heavy", "true");
});

const ENTRY_SHOTS = "session-insights/entry-points";
const RAIL_ICON = "extension-rail-session-insights-sessions";

/** A chat without a project whose session file holds a conversation; the reload reads its state from disk. */
async function seedProjectlessChat(page: Page, prompt: string): Promise<string> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	let sessionId: string;
	try {
		const created = await wire.request("chat.create", {});
		sessionId = created.sessionId;
		await wire.request("session.dispose", { sessionId });
		seedWorkspaceSession(created.workspace.worktreePath, {
			id: sessionId,
			messages: [
				{ role: "user", text: prompt, timestamp: Date.now() - 2_000 },
				{ role: "assistant", text: "Booked.", timestamp: Date.now() - 1_000 },
			],
		});
	} finally {
		wire.close();
	}
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(page.getByTestId("chat-item")).toHaveCount(1);
	return sessionId;
}

test("a chat's Insights link, its tab's menu and a closed chat's action open the one Insights tab on that chat's session", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedInsightsSessions(workspace);
	const { priced, unpriced, delegating } = INSIGHTS_SESSIONS;
	const extensionTabs = page.locator(EXTENSION_TAB);
	const panel = page.getByTestId("session-insights-panel");
	const opened = panel.getByTestId("hub-nav-session");
	try {
		await enterDefaultWorkspace(page);
		const chatTab = restoredChatTab(page, priced.id);
		await chatTab.click();
		const toolbar = page.getByTestId("chat-toolbar");
		await expect(toolbar.getByTestId("session-stats")).toContainText("$");
		const link = (await openChatMenu(page)).getByTestId("chat-header-link");
		await expect(link).toHaveText("Insights");
		await expect(link).toHaveAttribute("data-action", "session-insights.sessions");
		await shot(page, ENTRY_SHOTS, "chat-header");
		await link.click();
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		const session = await expectShown(panel, priced.id);
		await expect(session.getByTestId("session-insights-session-title")).toHaveText(priced.title);
		await expect(openSession(panel, priced.id)).toHaveText(priced.title);
		await expect(opened).toHaveCount(1);
		await expect(extensionTabs).toHaveCount(1);
		await expect(chatTab).toHaveAttribute("data-active", "false");
		await shot(page, ENTRY_SHOTS, "hub-from-chat");

		await openPersistedChat(page, unpriced.title);
		await expect(restoredChatTab(page, unpriced.id)).toHaveAttribute("data-active", "true");
		await (await openChatMenu(page)).getByTestId("chat-header-link").click();
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expectShown(panel, unpriced.id);
		await expect(opened).toHaveCount(2);
		await expect(extensionTabs).toHaveCount(1);

		await chatTab.click({ button: "right" });
		const action = page.getByTestId("tab-chat-action");
		await expect(action).toHaveText("Open in Insights");
		await shot(page, ENTRY_SHOTS, "tab-menu");
		await action.click();
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expectShown(panel, priced.id);
		await expect(opened).toHaveCount(2);
		await expect(extensionTabs).toHaveCount(1);

		await page.getByTestId("chat-history").first().click();
		const closed = page.locator(
			`[data-testid="closed-chat-row"][data-session-id="${delegating.id}"]`,
		);
		const fromHistory = closed.getByTestId("closed-chat-action");
		await expect(fromHistory).toHaveAttribute(
			"aria-label",
			`Open in Insights: ${delegating.title}`,
		);
		await fromHistory.hover();
		await expect(page.getByRole("tooltip")).toHaveText("Open in Insights");
		await shot(page, ENTRY_SHOTS, "recently-closed");
		await fromHistory.click();
		await expect(page.getByTestId("chat-history-popover")).toHaveCount(0);
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expectShown(panel, delegating.id);
		await expect(restoredChatTab(page, delegating.id)).toHaveCount(0);
		await expect(opened).toHaveCount(3);
		await expect(extensionTabs).toHaveCount(1);
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("a chat in the Chats list opens Insights on its session from its ⋯ menu, and an empty chat offers neither menu item nor link", async ({
	page,
}) => {
	await openFixtureProject(page);
	const sessionId = await seedProjectlessChat(page, "book the flights to Lisbon");
	await enterDefaultWorkspace(page);
	const row = page.getByTestId("chat-item");
	await row.hover();
	await row.getByTestId("chat-menu").click();
	const action = page.getByTestId("chat-actions").getByTestId("chat-row-action");
	await expect(action).toHaveText("Open in Insights");
	await shot(page, ENTRY_SHOTS, "chats-list");
	await action.click();
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	const panel = page.getByTestId("session-insights-panel");
	const session = await expectShown(panel, sessionId);
	await expect(session.getByTestId("session-insights-session-title")).toContainText(
		"book the flights to Lisbon",
	);
	await expect(page.getByTestId("left-stack")).toHaveCount(0);
	await pressPlatformShortcut(page, "Shift+F12");
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
	await expect(row).toHaveAttribute("data-active", "false");

	await page.getByTestId("add-chat").click();
	await expect(page.getByTestId("chat-item")).toHaveCount(2);
	const empty = page.locator('[data-testid="chat-item"][data-active="true"]');
	await expect(empty.getByTestId("chat-title")).toHaveAttribute("data-title-source", "default");
	await expect((await openChatMenu(page)).getByTestId("chat-header-link")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await empty.getByTestId("chat-menu").click();
	await expect(page.getByTestId("chat-actions")).toBeVisible();
	await expect(page.getByTestId("chat-row-action")).toHaveCount(0);
	await page.keyboard.press("Escape");
});

/** The Insights icon sits in the rail's top group right after the tools; the keyboard icon alone is in the footer. */
async function expectRailIconAtTop(rail: Locator): Promise<void> {
	const footer = rail.getByTestId("rail-footer");
	await expect(footer.getByTestId("open-shortcuts")).toBeVisible();
	await expect(footer.getByTestId(RAIL_ICON)).toHaveCount(0);
	const order = await rail.evaluate((element) =>
		[...element.querySelectorAll("[data-rail-entry], [data-rail-action]")].map((control) =>
			control.getAttribute("data-testid"),
		),
	);
	expect(order.slice(-2)).toEqual([RAIL_ICON, "open-shortcuts"]);
	expect(order.slice(0, -2).every((id) => id?.startsWith("tool-rail-"))).toBe(true);
}

test("the left rail's Insights icon follows the tools at its top, and it and its chord open the hub, on Project Home and in a workspace", async ({
	page,
}) => {
	await openFixtureProject(page);
	const chord = await keysPattern(page, ["⌃", "⌥", "I"], ["Ctrl", "Alt", "I"]);
	const rebound = await keysPattern(page, ["⇧", "⌘", "U"], ["Ctrl", "Shift", "U"]);
	const tooltip = (keys: RegExp) => new RegExp(`Insights\\s*${keys.source}`);
	const rail = page.getByTestId("left-layout-rail");
	const icon = rail.getByTestId(RAIL_ICON);
	await expect(icon).toHaveAccessibleName("Insights");
	await expectRailIconAtTop(rail);
	await icon.hover();
	await expect(page.getByRole("tooltip")).toHaveText(tooltip(chord));
	await shot(page, ENTRY_SHOTS, "rail-home");
	await icon.click();
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
	await pressPlatformShortcut(page, "Shift+F12");
	await expect(defaultWorkspaceRow(page)).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("session-insights-panel")).toBeVisible();

	await hubTab(page).getByTestId("editor-tab-close").click();
	await expect(hubTab(page)).toHaveCount(0);
	await page.keyboard.press("Control+Alt+KeyI");
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");

	const command = await paletteRow(page, ">insights");
	await expect(command).toContainText(chord);
	await shot(page, ENTRY_SHOTS, "palette");
	await closePalette(page);
	await rail.getByTestId("open-shortcuts").click();
	const section = page.locator(
		'[data-testid="shortcuts-section"][data-extension="session-insights"]',
	);
	const openRow = section.getByTestId("shortcuts-row").filter({ hasText: "Open Insights" });
	await expect(openRow).toContainText(chord);
	await openRow.scrollIntoViewIfNeeded();
	await shot(page, ENTRY_SHOTS, "cheatsheet");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("shortcuts-dialog")).toHaveCount(0);

	await hubTab(page).getByTestId("editor-tab-close").click();
	await expect(rail.locator('[data-testid^="tool-rail-"]').first()).toBeVisible();
	await expectRailIconAtTop(rail);
	await icon.hover();
	await expect(page.getByRole("tooltip")).toHaveText(tooltip(chord));
	await shot(page, ENTRY_SHOTS, "rail-workspace");
	await icon.click();
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	await hubTab(page).getByTestId("editor-tab-close").click();

	await setKeybindings(page, { "session-insights.openSessions": ["Mod+Shift+KeyU"] });
	await icon.hover();
	await expect(page.getByRole("tooltip")).toHaveText(tooltip(rebound));
	const row = await paletteRow(page, ">insights");
	await expect(row).toContainText(rebound);
	await closePalette(page);
	await page.keyboard.press("Control+Alt+KeyI");
	await expect(hubTab(page)).toHaveCount(0);
	await pressPlatformShortcut(page, "Shift+KeyU");
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
});

test("while Insights is off, no chat link, menu, rail icon or chord offers it, and all come back with it", async ({
	page,
}) => {
	await openFixtureProject(page);
	await seedProjectlessChat(page, "plan the offsite");
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "A chat with a session file",
		messages: [{ role: "user", text: "list the open issues", timestamp: 1_731_100_000_000 }],
	});
	await enterDefaultWorkspace(page);
	const chatTab = page.locator('[data-testid="editor-tab"][data-kind="chat"]').first();
	await expect(chatTab).toBeVisible();
	const link = page.getByTestId("chat-header-menu").getByTestId("chat-header-link");
	const icon = page.getByTestId("left-layout-rail").getByTestId(RAIL_ICON);
	await openChatMenu(page);
	await expect(link).toHaveText("Insights");
	await page.keyboard.press("Escape");
	await expect(icon).toBeVisible();

	await setInsightsEnabled(page, false);
	await openChatMenu(page);
	await expect(link).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(icon).toHaveCount(0);
	await expect(page.getByTestId("left-layout-rail").getByTestId("open-shortcuts")).toBeVisible();
	await chatTab.click({ button: "right" });
	await expect(page.getByRole("menu")).toBeVisible();
	await expect(page.getByTestId("tab-chat-action")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+Alt+KeyI");
	await expect(page.locator(EXTENSION_TAB)).toHaveCount(0);
	const chatRow = page.getByTestId("chat-item");
	await chatRow.getByTestId("chat-menu").click();
	await expect(page.getByTestId("chat-actions")).toBeVisible();
	await expect(page.getByTestId("chat-row-action")).toHaveCount(0);
	await page.keyboard.press("Escape");

	await setInsightsEnabled(page, true);
	await openChatMenu(page);
	await expect(link).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(icon).toBeVisible();
	await chatRow.getByTestId("chat-menu").click();
	await expect(page.getByTestId("chat-row-action")).toHaveCount(1);
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+Alt+KeyI");
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
});

const BADGE_SHOTS = "session-insights/badge";

function findingsToLookAt(count: number): string {
	return `${count} finding${count === 1 ? "" : "s"} to look at`;
}

test("the project's findings count shows as a quiet footnote on the rail icon and the chat link once the hub has read the project, drops at once on Hide, outlasts a reload and a restart of Insights, and never shows for a chat without a project", async ({
	page,
}) => {
	const wire = await routeInsightsWire(page);
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedStatsSessions(workspace);
	await enterDefaultWorkspace(page);
	const chatTab = restoredChatTab(page, STATS_SESSIONS.bridge.id);
	await expect(chatTab).toBeVisible();
	const icon = page.getByTestId("left-layout-rail").getByTestId(RAIL_ICON);
	const railPill = icon.getByTestId("extension-rail-badge");
	const more = page.getByTestId("chat-header-more");
	const link = page.getByTestId("chat-header-menu").getByTestId("chat-header-link");
	const linkPill = link.getByTestId("chat-header-link-badge");
	await expect.poll(() => wire.counts.length).toBeGreaterThan(0);
	for (const answer of wire.counts)
		expect(answer).toMatchObject({ count: 0, remembered: false, at: null });
	await expect(icon).toHaveAccessibleName("Insights");
	await expect(railPill).toHaveCount(0);
	await openChatMenu(page);
	await expect(link).toHaveText("Insights");
	await expect(linkPill).toHaveCount(0);
	await page.keyboard.press("Escape");

	await icon.click();
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	const panel = page.getByTestId("session-insights-panel");
	await expect(panel.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
	await expect(panel.getByTestId("project-overview")).toHaveAttribute("data-heavy", "true", {
		timeout: 10_000,
	});
	const navBadge = panel.getByTestId("hub-nav-findings").getByTestId("hub-findings-badge");
	const navCount = navBadge.locator('[aria-hidden="true"]');
	await expect(navCount).toHaveText(/^\d+$/);
	const total = Number(await navCount.textContent());
	expect(total).toBeGreaterThan(1);
	await expect(railPill).toHaveText(String(total));
	await expect(icon).toHaveAccessibleName(`Insights · ${findingsToLookAt(total)}`);
	await shot(page.getByTestId("left-layout-rail"), BADGE_SHOTS, "rail");

	await chatTab.click();
	await expect(more).toHaveAttribute("data-attention", "true");
	await openChatMenu(page);
	await expect(linkPill).toHaveText(String(total));
	await expect(link).toHaveText(`Insights${total}`);
	await expect(link).toHaveAccessibleName(`Insights · ${findingsToLookAt(total)}`);
	await shot(page, BADGE_SHOTS, "chat-header");
	await page.keyboard.press("Escape");
	await chatTab.click({ button: "right" });
	const action = page.getByTestId("tab-chat-action");
	await expect(action).toHaveText("Open in Insights");
	await expect(action).toHaveAccessibleName("Open in Insights");
	await shot(page, BADGE_SHOTS, "tab-menu");
	await page.keyboard.press("Escape");
	await expect(action).toHaveCount(0);

	await hubTab(page).click();
	await showProject(panel, "findings");
	await panel
		.locator('[data-testid="finding-card"][data-rule="rework"]')
		.getByTestId("finding-hide")
		.click();
	const left = String(total - 1);
	await expect(navCount).toHaveText(left);
	await expect(railPill).toHaveText(left);
	await expect(icon).toHaveAccessibleName(`Insights · ${findingsToLookAt(total - 1)}`);
	await chatTab.click();
	await openChatMenu(page);
	await expect(linkPill).toHaveText(left);
	await page.keyboard.press("Escape");

	await hubTab(page).getByTestId("editor-tab-close").click();
	await expect(hubTab(page)).toHaveCount(0);
	await pressPlatformShortcut(page, "Shift+F12");
	await expect(page.getByTestId("left-stack")).toBeVisible();
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(chatTab).toHaveAttribute("data-active", "true");
	await expect(railPill).toHaveText(left);
	await openChatMenu(page);
	await expect(linkPill).toHaveText(left);
	await page.keyboard.press("Escape");
	await expect(hubTab(page)).toHaveCount(0);

	await seedProjectlessChat(page, "plan the offsite");
	const chatRow = page.getByTestId("chat-item");
	await chatRow.click();
	await expect(chatRow).toHaveAttribute("data-active", "true");
	await openChatMenu(page);
	await expect(link).toHaveText("Insights");
	await expect(link).toHaveAccessibleName("Insights");
	await page.keyboard.press("Escape");
	await expect(icon).toHaveAccessibleName("Insights");
	await expect(railPill).toHaveCount(0);
	await chatRow.getByTestId("chat-menu").click();
	await expect(page.getByTestId("chat-row-action")).toHaveText("Open in Insights");
	await page.keyboard.press("Escape");
	await defaultWorkspaceRow(page).click();
	await expect(railPill).toHaveText(left);

	await setInsightsEnabled(page, false);
	await expect(icon).toHaveCount(0);
	await expect(page.getByTestId("extension-rail-badge")).toHaveCount(0);
	await openChatMenu(page);
	await expect(link).toHaveCount(0);
	await page.keyboard.press("Escape");
	await setInsightsEnabled(page, true);
	const asked = wire.counts.length;
	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(railPill).toHaveText(left);
	await openChatMenu(page);
	await expect(linkPill).toHaveText(left);
	await page.keyboard.press("Escape");
	await expect(hubTab(page)).toHaveCount(0);
	expect(wire.counts.slice(asked)).toContainEqual(
		expect.objectContaining({ count: total - 1, remembered: true }),
	);
});

test("a session's analysis traces its calls on a shared axis, explains a failing call and opens the chat at it", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedInsightsSessions(workspace);
	try {
		await enterDefaultWorkspace(page);
		await expect(restoredChatTab(page, INSIGHTS_SESSIONS.priced.id)).toBeVisible();
		const panel = await openInsightsPanel(page, { rows: INSIGHTS_ROWS });
		await hideAuxiliaryWorkbench(page);

		const session = await openAnalysis(panel, INSIGHTS_SESSIONS.priced.id);
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(1);
		await expect(session.getByTestId("session-insights-session-title")).toHaveText(
			INSIGHTS_SESSIONS.priced.title,
		);
		await expect(session.getByTestId("session-insights-session-tokens")).toContainText("45.5K");
		await expect(session.getByTestId("session-insights-session-cost")).toContainText("$0.42");
		await expect(session.getByTestId("session-insights-session-models")).toHaveText(
			"claude-sonnet-4-5",
		);
		await expect(session.getByTestId("session-insights-session-models")).toHaveAttribute(
			"aria-label",
			/anthropic\/claude-sonnet-4-5/,
		);
		await expectSection(panel, "overview");
		await expect(panel.getByTestId("hub-crumbs").locator("li")).toHaveText([
			"sample-project",
			INSIGHTS_SESSIONS.priced.title,
			"Overview",
		]);

		await showSection(panel, "trace");
		await expect(panel.getByTestId("hub-crumbs").locator("li").last()).toHaveText("Trace");
		const trace = session.getByTestId("trace-explorer");
		const rows = trace.getByTestId("trace-row");
		await expect(rows).toHaveCount(5);
		const repeat = trace.getByTestId("trace-repeat-badge");
		await expect(repeat).toHaveText("×2");
		await expect(trace.getByTestId("trace-filter-repeats")).toContainText("Repeats · 1");
		await expect(trace.getByTestId("trace-filter-retries")).toContainText("Retries · 1");
		await repeat.click();
		await expect(rows).toHaveCount(7);
		await expect(rows.nth(6)).toHaveAttribute("data-kind", "mark");
		await expect(rows.nth(6)).toContainText("Thinking level");
		await expect(rows.nth(0)).toHaveAttribute("data-kind", "mark");
		await expect(rows.nth(1)).toHaveAttribute("data-kind", "turn");
		await expect(rows.nth(1)).toContainText("refactor the retry helper");
		const failing = trace.locator('[data-testid="trace-row"][data-kind="tool"][data-error="true"]');
		await expect(failing).toHaveCount(1);
		await expect(failing).toContainText("bun test retry");
		await expect(failing.getByTestId("trace-error-badge")).toHaveText("exit 1");
		await expect(trace.getByTestId("trace-canvas")).toBeVisible();
		await expect(trace.getByTestId("trace-gantt")).toHaveAttribute("aria-hidden", "true");
		await expect(trace.getByTestId("trace-filter-errors")).toContainText("Errors · 1");
		await shot(page, "session-insights-s3", "trace");

		await failing.click();
		const details = trace.getByTestId("trace-details");
		await expect(details).toHaveAttribute("data-event-id", /^tool:/);
		await expect(details.getByTestId("details-title")).toContainText("bash");
		await expect(details.getByTestId("details-status")).toHaveText("failed");
		await expect(details.getByTestId("details-tab-result")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const result = details.getByTestId("details-result");
		await expect(result).toContainText("1 test failed: retries forever");
		await expect(result).toContainText("Command exited with code 1");
		await expect(details.getByTestId("details-duration")).toHaveText("15 s");
		await expect(details.getByTestId("details-next")).toContainText("claude-sonnet-4-5");
		await shot(page, "session-insights-s3", "details-result");

		await details.getByTestId("details-tab-input").click();
		await expect(details.getByTestId("details-rendered").getByTestId("tool-bash")).toContainText(
			"bun test retry",
		);
		await details.getByTestId("details-view-json").click();
		const input = details.getByTestId("details-input");
		await expect(input).toContainText("command");
		await expect(input).toContainText('"bun test retry"');
		await shot(page, "session-insights-s3", "details-input-json");

		await trace.getByTestId("trace-filter-errors").click();
		await expect(rows).toHaveCount(3);
		await trace.getByTestId("trace-filter-all").click();
		await expect(rows).toHaveCount(7);

		await trace.getByTestId("trace-search").fill("retries forever");
		await expect(trace.getByTestId("trace-search-count")).toHaveText("1/1");
		await trace.getByTestId("trace-search").press("Escape");
		await expect(trace.getByTestId("trace-tree")).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(details.getByTestId("details-title")).toContainText("claude-sonnet-4-5");
		await page.keyboard.press("ArrowUp");
		await expect(details.getByTestId("details-status")).toHaveText("failed");
		await page.keyboard.press("z");
		await expect(trace.getByTestId("trace-tree")).toBeFocused();
		await expect(page.getByTestId("hint-mode")).toHaveCount(0);
		await page.keyboard.press("f");
		await expect(page.getByTestId("hint-mode")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("hint-mode")).toHaveCount(0);
		await expect(trace.getByTestId("trace-tree")).toBeFocused();

		await details.getByTestId("details-open-chat").click();
		const chatTab = restoredChatTab(page, INSIGHTS_SESSIONS.priced.id);
		await expect(chatTab).toHaveAttribute("data-active", "true");
		await expect(
			page.locator('[data-chat-row-id="activity:bash-1"] [data-flash]', {
				hasText: "bun test retry",
			}),
		).toBeVisible();
		await shot(page, "session-insights-s3", "open-in-chat");

		await hubTab(page).click();
		await expectShown(panel, INSIGHTS_SESSIONS.priced.id);
		await expectSection(panel, "trace");
		await showProject(panel, "sessions");
		const delegating = await openAnalysis(panel, INSIGHTS_SESSIONS.delegating.id);
		await expect(panel.getByTestId("hub-nav-session")).toHaveCount(2);
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(1);
		await showSection(panel, "trace");
		const spawned = delegating.locator('[data-testid="trace-row"][data-kind="subagent"]');
		await expect(spawned).toContainText("scout");
		await expect(spawned).toContainText("audit the retry paths");
		await expect(spawned).toContainText("completed");
		await spawned.click();
		await expect(delegating.getByTestId("details-tab-subagent")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(delegating.getByTestId("details-duration")).toHaveText("≈ 50 s");
		await shot(page, "session-insights-s3", "trace-subagent");
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("a failed call folded into a repeat shows for a jump to it and for the Errors filter", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedRepeatSession(workspace);
	await enterDefaultWorkspace(page);
	const panel = await openInsightsPanel(page, { rows: [REPEAT_SESSION.id] });
	await hideAuxiliaryWorkbench(page);

	const search = panel.getByTestId("session-insights-search");
	await search.fill("tool:bash error:yes");
	const view = panel.getByTestId("insights-search-view");
	await expect(view.getByTestId("insights-search-status")).toHaveAttribute("data-phase", "done");
	const hit = view.getByTestId("insights-search-hit");
	await expect(hit).toHaveCount(1);
	const eventId = await hit.getAttribute("data-event-id");
	await hit.click();
	const session = await expectShown(panel, REPEAT_SESSION.id);
	await expectSection(panel, "trace");
	const trace = session.getByTestId("trace-explorer");
	const selected = trace.locator('[data-testid="trace-row"][data-selected="true"]');
	await expect(selected).toHaveAttribute("data-event-id", eventId ?? "");
	await expect(selected).toHaveAttribute("data-error", "true");
	await expect(trace.getByTestId("trace-details").getByTestId("details-status")).toHaveText(
		"failed",
	);
	const badge = trace.getByTestId("trace-repeat-badge");
	await expect(badge).toHaveText("×2");
	await expect(badge).toHaveAttribute("data-open", "true");

	const failing = trace.locator('[data-testid="trace-row"][data-kind="tool"][data-error="true"]');
	await badge.click();
	await expect(badge).toHaveAttribute("data-open", "false");
	await expect(failing).toHaveCount(0);
	await expect(selected).toContainText("bun test retry");
	await expect(selected).not.toHaveAttribute("data-error", "true");

	await trace.getByTestId("trace-filter-errors").click();
	await expect(failing).toHaveCount(1);
	await expect(failing).toContainText("bun test retry");
	await expect(trace.getByTestId("trace-row")).toHaveCount(3);
	await trace.getByTestId("trace-filter-all").click();
	await expect(failing).toHaveCount(0);
});

const LONG_TRACE = { id: "e2e-insights-long-trace", title: "Walk the long trace" } as const;

/** One turn of 80 distinct shell calls: 161 trace rows, taller than the tree at any density. */
function seedLongTrace(workspace: { worktreePath: string }): void {
	const start = Date.UTC(2024, 10, 20, 12);
	seedWorkspaceSession(workspace.worktreePath, {
		id: LONG_TRACE.id,
		name: LONG_TRACE.title,
		messages: [
			{ role: "user", text: "run every step", timestamp: start },
			...Array.from({ length: 80 }, (_, n) => {
				const at = start + 1_000 + n * 4_000;
				return [
					{
						role: "assistant" as const,
						provider: "anthropic",
						model: "claude-sonnet-4-5",
						content: [
							{
								type: "toolCall" as const,
								id: `step-${n}`,
								name: "bash",
								arguments: { command: `echo step ${n}` },
							},
						],
						stopReason: "toolUse" as const,
						timestamp: at,
						durationMs: 1_000,
					},
					{
						role: "toolResult" as const,
						toolCallId: `step-${n}`,
						toolName: "bash",
						content: [{ type: "text" as const, text: `step ${n}` }],
						isError: false,
						timestamp: at + 2_000,
						durationMs: 500,
					},
				];
			}).flat(),
		],
	});
}

/** The trace rows wholly inside the tree's scroller, top to bottom, by event id. */
function rowsInView(scroller: Locator): Promise<string[]> {
	return scroller.evaluate((element) => {
		const box = element.getBoundingClientRect();
		const bottom = box.top + element.clientHeight;
		return [...element.querySelectorAll<HTMLElement>('[data-testid="trace-row"]')]
			.map((row) => ({ row, at: row.getBoundingClientRect() }))
			.filter(({ at }) => at.top >= box.top - 0.5 && at.bottom <= bottom + 0.5)
			.sort((a, b) => a.at.top - b.at.top)
			.map(({ row }) => row.dataset.eventId ?? "");
	});
}

test("a Density change keeps the trace's selection in view, else puts its top row back on top", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1600, height: 900 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedLongTrace(workspace);
	await enterDefaultWorkspace(page);
	const panel = await openInsightsPanel(page, { rows: [LONG_TRACE.id] });
	await hideAuxiliaryWorkbench(page);
	const session = await openAnalysis(panel, LONG_TRACE.id);
	await showSection(panel, "trace");
	const trace = session.getByTestId("trace-explorer");
	const scroller = trace.getByTestId("trace-tree").locator("[data-virtuoso-scroller]");
	await expect(trace.getByTestId("trace-row").first()).toBeVisible();
	const setDensity = (stop: string) =>
		page.evaluate((value) => {
			document.documentElement.dataset.density = value;
		}, stop);

	await scroller.evaluate((element) => {
		element.scrollTop = 600;
	});
	await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(600);
	await expect.poll(async () => (await rowsInView(scroller)).length).toBeGreaterThan(5);
	const bottom = (await rowsInView(scroller)).at(-1) ?? "";
	const selected = trace.locator(`[data-testid="trace-row"][data-event-id="${bottom}"]`);
	await selected.click();
	await expect(selected).toHaveAttribute("data-selected", "true");
	for (const [stop, height] of [
		["2", "26px"],
		["-2", "20px"],
	] as const) {
		await setDensity(stop);
		await expect(selected).toHaveCSS("height", height);
		await expect.poll(() => rowsInView(scroller)).toContain(bottom);
	}

	await scroller.evaluate((element) => {
		element.scrollTop = element.scrollHeight;
	});
	await expect.poll(() => rowsInView(scroller)).not.toContain(bottom);
	await expect.poll(async () => (await rowsInView(scroller)).length).toBeGreaterThan(5);
	const top = await scroller.evaluate((element) => {
		const box = element.getBoundingClientRect();
		return [...element.querySelectorAll<HTMLElement>('[data-testid="trace-row"]')]
			.map((row) => ({ row, at: row.getBoundingClientRect() }))
			.filter(({ at }) => at.top + at.height / 2 >= box.top)
			.sort((a, b) => a.at.top - b.at.top)[0]?.row.dataset.eventId;
	});
	expect(top).toBeDefined();
	await setDensity("2");
	await expect(trace.getByTestId("trace-row").first()).toHaveCSS("height", "26px");
	await expect.poll(async () => (await rowsInView(scroller))[0]).toBe(top);
	await page.evaluate(() => {
		delete document.documentElement.dataset.density;
	});
});

type HeldFramesWindow = Window & { releaseHeldFrames?: () => Promise<void> };

/** Lets animation frames run until trace rows of `height` px are drawn, then holds them all until `releaseFrames`. */
function holdFramesOnceDrawn(page: Page, height: number): Promise<void> {
	return page.evaluate((rowHeight) => {
		const request = window.requestAnimationFrame;
		const cancel = window.cancelAnimationFrame;
		const held = new Map<number, FrameRequestCallback>();
		let next = -1;
		let released = false;
		const drawn = () =>
			document.querySelector<HTMLElement>('[data-testid="trace-row"]')?.offsetHeight === rowHeight;
		const run = (id: number) => {
			const callback = held.get(id);
			if (!callback || (!released && drawn())) return;
			held.delete(id);
			callback(performance.now());
		};
		window.requestAnimationFrame = (callback) => {
			const id = next--;
			held.set(id, callback);
			request.call(window, () => run(id));
			return id;
		};
		window.cancelAnimationFrame = (id) => {
			if (!held.delete(id)) cancel.call(window, id);
		};
		(window as HeldFramesWindow).releaseHeldFrames = async () => {
			released = true;
			window.requestAnimationFrame = request;
			for (const id of [...held.keys()]) run(id);
			for (let frame = 0; frame < 3; frame++)
				await new Promise((resolve) => request.call(window, resolve));
		};
	}, height);
}

/** Runs the held frames, then lets three real ones pass. */
function releaseFrames(page: Page): Promise<void> {
	return page.evaluate(() => (window as HeldFramesWindow).releaseHeldFrames?.());
}

test("a scroll the reader makes before the trace's own reveal has run is kept, on opening and across a Density change", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1600, height: 900 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedLongTrace(workspace);
	await enterDefaultWorkspace(page);
	const panel = await openInsightsPanel(page, { rows: [LONG_TRACE.id] });
	await hideAuxiliaryWorkbench(page);
	const session = await openAnalysis(panel, LONG_TRACE.id);
	const trace = session.getByTestId("trace-explorer");
	const scroller = trace.getByTestId("trace-tree").locator("[data-virtuoso-scroller]");
	const firstRow = trace.getByTestId("trace-row").first();
	const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
	const wheel = async (delta: number) => {
		const before = await scrollTop();
		await scroller.hover();
		await page.mouse.wheel(0, delta);
		await expect.poll(scrollTop).toBe(before + delta);
	};
	const setDensity = (stop: string) =>
		page.evaluate((value) => {
			document.documentElement.dataset.density = value;
		}, stop);

	await holdFramesOnceDrawn(page, 22);
	await showSection(panel, "trace");
	await expect(firstRow).toBeVisible();
	await wheel(1_200);
	await releaseFrames(page);
	expect(await scrollTop()).toBe(1_200);

	await expect.poll(async () => (await rowsInView(scroller)).length).toBeGreaterThan(5);
	const picked = (await rowsInView(scroller))[3] ?? "";
	const selected = trace.locator(`[data-testid="trace-row"][data-event-id="${picked}"]`);
	await selected.click();
	await expect(selected).toHaveAttribute("data-selected", "true");
	await holdFramesOnceDrawn(page, 26);
	await setDensity("2");
	await expect(firstRow).toHaveCSS("height", "26px");
	const revealed = await scrollTop();
	await wheel(2_000);
	await releaseFrames(page);
	expect(await scrollTop()).toBe(revealed + 2_000);

	await expect.poll(async () => (await rowsInView(scroller)).length).toBeGreaterThan(5);
	const top = (await rowsInView(scroller))[0];
	expect(await rowsInView(scroller)).not.toContain(picked);
	await setDensity("-2");
	await expect(firstRow).toHaveCSS("height", "20px");
	await expect.poll(async () => (await rowsInView(scroller))[0]).toBe(top);
	await page.evaluate(() => {
		delete document.documentElement.dataset.density;
	});
});

test("turn cards and the actor timeline read one session's turns", async ({ page }) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedTimelineSessions(workspace);
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, TIMELINE_SESSIONS.docs.id)).toBeVisible();
	const panel = await openInsightsPanel(page, {
		rows: [TIMELINE_SESSIONS.busy.id, TIMELINE_SESSIONS.docs.id],
	});
	await hideAuxiliaryWorkbench(page);

	const session = await openAnalysis(panel, TIMELINE_SESSIONS.busy.id);
	await showSection(panel, "trace");
	await session.getByTestId("session-insights-trace-mode-turns").click();
	const cards = session.getByTestId("turn-card");
	await expect(cards).toHaveCount(3);
	await expect(cards.nth(0)).toContainText("plan the timeline view");
	await expect(cards.nth(0)).toHaveAttribute("data-expanded", "true");
	await expect(cards.nth(0).getByTestId("turn-figures")).toContainText("1 error");
	await expect(cards.nth(0).getByTestId("turn-figures")).toContainText("waited for you 3 min");
	await expect(cards.nth(2)).toHaveAttribute("data-trigger", "background");
	await expect(cards.nth(2).getByTestId("turn-trigger")).toHaveText("background command finished");
	await expect(session.getByTestId("turns-filter-errors")).toContainText("With errors · 1");
	await shot(page, "session-insights/s4", "turns");

	await cards.nth(1).getByTestId("turn-card-toggle").click();
	await expect(cards.nth(1)).toHaveAttribute("data-expanded", "true");
	const details = session.getByTestId("trace-details");
	await expect(details.getByTestId("details-prompt")).toContainText(
		"now run the build in the background",
	);
	const failing = cards.nth(0).locator('[data-testid="turn-step-tool"]', { hasText: "bun test" });
	await failing.click();
	await expect(failing).toHaveAttribute("aria-pressed", "true");
	await expect(details.getByTestId("details-title")).toContainText("bash");
	await expect(details.getByTestId("details-status")).toHaveText("failed");
	await expect(details.getByTestId("details-result")).toContainText("1 test failed");
	await shot(page, "session-insights/s4", "turns-step-details");

	await session.getByTestId("session-insights-trace-mode-tree").click();
	const selectedRow = session.locator('[data-testid="trace-row"][data-selected="true"]');
	await expect(selectedRow).toHaveAttribute("data-kind", "tool");
	await expect(selectedRow).toContainText("bun test timeline");

	await session.getByTestId("session-insights-trace-mode-timeline").click();
	const timeline = session.getByTestId("timeline-view");
	await expect(timeline.getByTestId("timeline-canvas")).toBeVisible();
	await expect(timeline.getByTestId("timeline-axis")).toBeVisible();
	const gapLabels = timeline.getByTestId("timeline-gap-label");
	await expect(gapLabels.first()).toBeAttached();
	await expect(
		timeline.locator('[data-testid="timeline-gap-label"][data-cause="user"]').first(),
	).toContainText("waited for you");
	await expect(
		timeline.locator('[data-testid="timeline-gap-label"][data-cause="background"]'),
	).toContainText("waited for background work");
	await expect(timeline.getByTestId("timeline-waits")).toContainText("You");
	await expect(timeline.getByTestId("trace-details").getByTestId("details-title")).toContainText(
		"bash",
	);
	await shot(page, "session-insights/s4", "timeline");
	await timeline.getByTestId("timeline-axis-steps").click();
	await expect(timeline.getByTestId("timeline-gap-label")).toHaveCount(0);
	await shot(page, "session-insights/s4", "timeline-steps");
});

test("subagent waves, the plan and skill bands, and errors as recovery chains explain one session", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedPlanSessions(workspace);
	try {
		await enterDefaultWorkspace(page);
		await expect(restoredChatTab(page, PLAN_SESSIONS.release.id)).toBeVisible();
		const panel = await openInsightsPanel(page, { rows: [PLAN_SESSIONS.release.id] });
		await hideAuxiliaryWorkbench(page);
		const session = await openAnalysis(panel, PLAN_SESSIONS.release.id);
		await showSection(panel, "trace");
		const trace = session.getByTestId("trace-explorer");

		const planBand = trace.getByTestId("trace-band-plan");
		await expect(planBand).toHaveText("Plan · 3 steps");
		await expect(trace.getByTestId("trace-band-skills")).toHaveText("Skills · 1");
		await expect(trace.getByTestId("trace-filter-retries")).toContainText("Retries · 1");
		await planBand.click();
		await page
			.getByTestId("trace-band-plan-item")
			.filter({ hasText: "1. Bump the version" })
			.click();
		await expect(trace.getByTestId("trace-selection")).toContainText("1. Bump the version");
		await expect(trace.getByTestId("trace-focus")).toHaveAttribute("aria-pressed", "true");
		const lint = trace.locator('[data-testid="trace-row"][data-kind="tool"]', {
			hasText: "bunx biome check src/version.ts",
		});
		await expect(lint).not.toHaveAttribute("data-dimmed", "true");
		await expect(
			trace.locator('[data-testid="trace-row"][data-dimmed="true"]').first(),
		).toBeVisible();
		await shot(page, "session-insights/s5", "trace-plan-focus");
		await trace.getByTestId("trace-focus").click();
		await trace.getByTestId("trace-filter-all").click();
		await trace.getByTestId("trace-tree").focus();
		await page.keyboard.press("r");
		await expect(trace.locator('[data-testid="trace-row"][data-selected="true"]')).toContainText(
			"bunx biome check src/version.ts",
		);
		await page.keyboard.press("r");
		await expect(trace.locator('[data-testid="trace-row"][data-selected="true"]')).toContainText(
			"bunx biome check --write src/version.ts",
		);
		await setKeybindings(page, { "session-insights.previousRetry": ["KeyT"] });
		await expect(trace.getByTestId("trace-legend")).toContainText("R/T retries");
		await trace.getByTestId("trace-tree").focus();
		await page.keyboard.press("Shift+R");
		await expect(trace.locator('[data-testid="trace-row"][data-selected="true"]')).toContainText(
			"bunx biome check --write src/version.ts",
		);
		await page.keyboard.press("t");
		await expect(trace.locator('[data-testid="trace-row"][data-selected="true"]')).toContainText(
			"bunx biome check src/version.ts",
		);
		await resetKeybindings(page);

		const spawned = trace.locator('[data-testid="trace-row"][data-kind="subagent"]');
		await expect(spawned).toHaveCount(2);
		await expect(spawned.nth(0)).toContainText("reviewer");
		await expect(spawned.nth(0)).toContainText("Area: the changelog wording");
		await spawned.nth(0).locator("[data-twisty]").click();
		const nested = trace.locator(
			`[data-testid="trace-row"][data-event-id^="child:${PLAN_SESSIONS.changelog.id}/"]`,
		);
		await expect(nested.first()).toBeVisible();
		await expect(nested.filter({ hasText: "CHANGELOG.md" })).toHaveCount(1);
		await spawned.nth(0).click();
		const details = trace.getByTestId("trace-details");
		await expect(details.getByTestId("details-tab-subagent")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const tab = details.getByTestId("subagent-tab");
		await expect(tab.getByTestId("subagent-why")).toContainText("Area: the changelog wording");
		await expect(tab.getByTestId("subagent-rationale")).toContainText(
			"I'm spinning up two reviewers",
		);
		await expect(tab.getByTestId("subagent-what")).toContainText(
			"The changelog wording is consistent.",
		);
		await expect(tab.getByTestId("subagent-consumed")).toBeVisible();
		await expect(tab.getByTestId("subagent-sibling")).toHaveCount(2);
		await expect(tab.getByTestId("subagent-activity")).toBeVisible();
		await shot(page, "session-insights/s5", "trace-subagent");

		await showSection(panel, "subagents");
		const waves = session.getByTestId("subagent-wave");
		await expect(waves).toHaveCount(1);
		await expect(waves.getByTestId("subagent-lane")).toHaveCount(2);
		await expect(waves.getByTestId("subagent-wave-why")).toContainText(
			"I'm spinning up two reviewers",
		);
		await expect(session.getByTestId("subagents-chips")).toContainText("reviewer ×2");
		await expect(session.getByTestId("subagents-chips")).toContainText("at most 2 in parallel");
		await shot(page, "session-insights/s5", "subagents");
		await waves
			.locator(`[data-testid="subagent-lane"][data-child-id="${PLAN_SESSIONS.version.id}"]`)
			.click();
		await expectSection(panel, "trace");
		await expect(
			session.locator('[data-testid="trace-row"][data-selected="true"]'),
		).toHaveAttribute("data-kind", "subagent");
		await expect(session.getByTestId("subagent-why")).toContainText("Area: the version bump");

		await showSection(panel, "errors");
		const chain = session.locator('[data-testid="errors-chain"][data-outcome="recovered"]');
		await expect(chain).toHaveCount(1);
		await expect(session.getByTestId("errors-tool-row")).toHaveAttribute("data-tool", "bash");
		await chain.click();
		const detail = session.getByTestId("errors-detail");
		await expect(detail.getByTestId("errors-attempt")).toHaveCount(2);
		await expect(detail.getByTestId("errors-diff")).toContainText("--write");
		await expect(detail.locator('[data-testid="errors-diff"] [data-op="added"]')).toContainText(
			"--write",
		);
		await expect(detail.getByTestId("errors-between")).toContainText("edit");
		await expect(detail.getByTestId("errors-cluster")).toContainText(
			"Forbidden non-null assertion",
		);
		await shot(page, "session-insights/s5", "errors");
		await detail.getByTestId("errors-show-in-trace").click();
		await expectSection(panel, "trace");
		await expect(session.getByTestId("trace-selection")).toContainText("Chain #1");
		await expect(session.locator('[data-testid="trace-row"][data-selected="true"]')).toContainText(
			"bunx biome check src/version.ts",
		);

		await session.getByTestId("session-insights-trace-mode-turns").click();
		const card = session.getByTestId("turn-card").first();
		await expect(card.getByTestId("turn-plan-badge")).toContainText("3 steps · 2 done");
		await expect(card.getByTestId("turn-skill-badge")).toHaveText("todos");
		await shot(page, "session-insights/s5", "turns-badges");

		await session.getByTestId("session-insights-trace-mode-timeline").click();
		const timeline = session.getByTestId("timeline-view");
		await expect(timeline.getByTestId("timeline-plan")).toHaveAttribute("aria-pressed", "true");
		await timeline.getByTestId("timeline-plan-pick").click();
		await page
			.getByTestId("timeline-plan-pick-item")
			.filter({ hasText: "2. Write the changelog" })
			.click();
		await expect(timeline.getByTestId("timeline-plan-pick")).toContainText(
			"2. Write the changelog",
		);
		await shot(page, "session-insights/s5", "timeline-plan");
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("context and cache, why a session was expensive and its files explain one session", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedContextSession(workspace);
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, CONTEXT_SESSIONS.refactor.id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: [CONTEXT_SESSIONS.refactor.id] });
	await hideAuxiliaryWorkbench(page);
	const session = await openAnalysis(panel, CONTEXT_SESSIONS.refactor.id);

	await page.setViewportSize({ width: 1440, height: 800 });
	await session.getByTestId("overview-link-context").click();
	await expectSection(panel, "cost");
	await expect(session.getByTestId("cost-context-cost").getByTestId("cost-view")).toBeAttached();
	const context = session.getByTestId("cost-context-context").getByTestId("context-view");
	await expect(context.getByTestId("context-chart")).toBeInViewport();
	const scroll = session.getByTestId("cost-context");
	await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
	await showSection(panel, "overview");
	await showSection(panel, "cost");
	await expect(context.getByTestId("context-chart")).toBeAttached();
	expect(await scroll.evaluate((element) => element.scrollTop)).toBe(0);
	await page.setViewportSize({ width: 1920, height: 1080 });
	await expect(context.getByTestId("context-chart")).toHaveAttribute("data-calls", "15");
	await expect(context.getByTestId("context-chart")).toHaveAttribute("data-misses", "4");
	await expect(context.getByTestId("context-cliff")).toHaveText(
		/^compaction 39\.9K → 9\.5K \(−\d+%\)$/,
	);
	await expect(context.getByTestId("context-switch")).toHaveText("→ openai/gpt-5");
	const misses = context.getByTestId("context-miss");
	await expect(misses).toHaveCount(4);
	for (const cause of ["systemPrompt", "modelChange", "pause", "compaction"])
		await expect(
			context.locator(`[data-testid="context-miss"] [data-cause="${cause}"]`),
		).toHaveCount(1);
	await expect(context.getByTestId("context-call")).toBeVisible();
	await expect(context.getByTestId("context-waffle")).toBeVisible();
	await shot(page, "session-insights/s6", "context");

	await misses.first().getByRole("button").click();
	await expect(context.getByTestId("context-call")).toContainText("Model call #10");
	await expect(context.getByTestId("context-call-miss")).toContainText("system prompt changed");
	await context.getByTestId("context-open-diff").click();
	const diff = context.getByTestId("request-diff");
	await expect(diff).toContainText("Request #10");
	await expect(diff).toContainText("against #9");
	await expect(
		diff.locator('[data-testid="request-check"][data-cause="systemPrompt"]'),
	).toHaveAttribute("data-found", "true");
	await expect(diff.locator('[data-testid="request-check"][data-cause="pause"]')).toHaveAttribute(
		"data-found",
		"false",
	);
	const skills = diff.locator('[data-testid="request-section"][data-status="changed"]');
	await expect(skills).toContainText("skills");
	await expect(skills.locator('[data-op="added"]')).toContainText("docs-sync");
	await expect(diff.locator('[data-testid="request-message"][data-state="new"]')).toHaveCount(2);
	await expect(diff.getByTestId("request-miss")).toContainText("the system prompt section skills");
	await expect(context.getByTestId("request-row")).toHaveCount(15);
	await expect(context.locator('[data-testid="request-row"][aria-pressed="true"]')).toHaveAttribute(
		"data-miss",
		"true",
	);
	await shot(page, "session-insights/s6", "request-diff");

	await session.getByTestId("cost-context-cost").scrollIntoViewIfNeeded();
	const cost = session.getByTestId("cost-view");
	await expect(cost.getByTestId("cost-diagnosis")).toHaveAttribute("data-kind", "cacheRewrites");
	await expect(cost.getByTestId("cost-diagnosis")).toContainText(
		"Expensive because of cache rewrites: 3 calls wrote a large context to the cache again",
	);
	await expect(cost.getByTestId("cost-moment").first()).toHaveAttribute("data-rank", "1");
	await expect(cost.getByTestId("cost-spike")).toHaveCount(3);
	await expect(cost.getByTestId("cost-spike-cause").first()).toBeVisible();
	await shot(page, "session-insights/s6", "why-expensive");
	const topCall = cost.getByTestId("cost-moment").first().getByTestId("cost-moment-call");
	const callText = (await topCall.textContent()) ?? "";
	await topCall.click();
	await expectSection(panel, "trace");
	await expect(session.locator('[data-testid="trace-row"][data-selected="true"]')).toHaveAttribute(
		"data-kind",
		"llm",
	);
	expect(callText).toMatch(/^call #\d+ · \$/);

	await showSection(panel, "files");
	const files = session.getByTestId("files-view");
	const parser = files.locator('[data-testid="files-row"][data-path="src/parser.ts"]');
	await expect(parser).toHaveAttribute("data-rework", "true");
	await expect(parser.getByTestId("files-rework")).toHaveText("5×");
	await expect(parser.getByTestId("files-failed")).toHaveCount(1);
	await expect(
		files.locator('[data-testid="files-row"][data-path="docs/parser.md"]'),
	).toBeVisible();
	await parser.getByRole("button").first().click();
	const detail = files.getByTestId("files-detail");
	await expect(detail).toHaveAttribute("data-path", "src/parser.ts");
	await expect(detail.getByTestId("files-diff")).toHaveCount(5);
	await expect(detail.getByTestId("files-diff").first()).toContainText("+const next0 = 0;");
	await expect(detail.locator('[data-testid="files-touch"][data-failed="true"]')).toHaveCount(1);
	await expect(detail.getByTestId("files-open")).toBeEnabled();
	await shot(page, "session-insights/s6", "files");
	const readme = files.locator('[data-testid="files-row"][data-path="README.md"]');
	await readme.getByRole("button").first().click();
	await expect(files.getByTestId("files-detail")).toHaveAttribute("data-path", "README.md");
	await files.getByTestId("files-open").click();
	await expect(
		page.locator('[data-testid="editor-tab"][data-kind="file"]').filter({ hasText: "README.md" }),
	).toBeVisible();
});

test("statistics find a failing command and unused skills, chart usage by day and rank the hottest files", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedStatsSessions(workspace);
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, STATS_SESSIONS.bridge.id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: STATS_ROWS });
	await hideAuxiliaryWorkbench(page);

	await showProject(panel, "findings");
	await expect(panel.getByTestId("hub-crumbs").locator("li").last()).toHaveText("What to do");
	const stats = panel.getByTestId("stats-view");
	await expect(stats).toHaveAttribute("data-section", "findings");
	const findings = stats.getByTestId("findings-view");
	await expect(findings).toBeVisible();
	await expect(stats.getByTestId("stats-progress")).toHaveCount(0);
	const failing = findings.locator('[data-testid="finding-card"][data-rule="commandFailing"]');
	await expect(failing).toHaveCount(1);
	await expect(failing).toContainText("“bun run lint” fails systematically");
	await expect(failing.getByTestId("finding-why")).toContainText(
		/Failed in 3 of 6 runs \(50%, 95% Wilson interval \d+%–\d+%\) in 2 sessions/,
	);
	await expect(failing.getByTestId("finding-rate")).toBeVisible();
	await expect(failing.getByTestId("finding-quote")).toContainText("Unexpected any");
	await expect(failing.getByTestId("finding-worked").locator('[data-op="added"]')).toContainText(
		"--fix",
	);
	const never = findings.locator('[data-testid="finding-card"][data-rule="skillNeverLoaded"]');
	await expect(never).toContainText("2 skills were never loaded");
	await expect(never.getByTestId("finding-name")).toHaveText(["deploy-docs", "release-notes"]);
	await expect(findings.locator('[data-testid="finding-card"][data-rule="rework"]')).toContainText(
		"src/parser.ts",
	);
	await expect(
		findings.locator('[data-testid="finding-card"][data-rule="repeatedInstruction"]'),
	).toContainText("Run the linters and the tests before you tell me the task is done.");
	await shot(panel, "session-insights/s7", "findings");

	const rework = findings.locator('[data-testid="finding-card"][data-rule="rework"]');
	await rework.getByTestId("finding-hide").click();
	await expect(rework).toHaveCount(0);
	await findings.getByTestId("findings-show-hidden").click();
	await expect(rework).toHaveAttribute("data-hidden", "true");
	await rework.getByTestId("finding-hide").click();
	await expect(rework).toHaveAttribute("data-hidden", "false");

	await failing.getByTestId("finding-show-sessions").click();
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");
	await expect(panel.getByTestId("session-insights-filter")).toContainText(
		"“bun run lint” fails systematically · 2 sessions",
	);
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(2);
	await expect(insightsRow(panel, STATS_SESSIONS.bridge.id)).toHaveCount(0);
	await shot(panel, "session-insights/s7", "show-sessions");
	await panel.getByTestId("session-insights-filter-clear").click();
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(3);

	await showProject(panel, "usage");
	const usage = stats.getByTestId("usage-view");
	await expect(usage.getByTestId("usage-chart")).toHaveAttribute("data-days", "3");
	await expect(usage.getByTestId("usage-series")).toHaveCount(2);
	await expect(usage.getByTestId("usage-markers")).toContainText("claude-bridge/claude-sonnet-4-5");
	const models = usage.getByTestId("usage-table-models");
	await expect(models.getByTestId("usage-row")).toHaveCount(2);
	await expect(
		models.locator('[data-testid="usage-row"][data-name="claude-bridge/claude-sonnet-4-5"]'),
	).toContainText("$0 · not recorded");
	await usage.getByTestId("usage-metric-tokens").click();
	await shot(panel, "session-insights/s7", "usage");
	await usage.getByTestId("usage-tab-commands").click();
	const lint = usage.locator('[data-testid="usage-row"][data-name="bun run lint"]');
	await expect(lint.getByTestId("usage-tool-errors")).toHaveText("3");
	await lint.getByTestId("usage-row-name").click();
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(2);
	await panel.getByTestId("session-insights-filter-clear").click();

	await showProject(panel, "hotspots");
	const hotspots = stats.getByTestId("hotspots-view");
	const parser = hotspots.locator('[data-testid="hotspot-row"][data-path="src/parser.ts"]');
	await expect(parser).toHaveAttribute("data-action", "split");
	await expect(parser).toHaveAttribute("data-rework", "true");
	await expect(parser.getByTestId("hotspot-touches")).toHaveText("12");
	await parser.getByTestId("hotspot-action").click();
	const detail = hotspots.getByTestId("hotspot-detail");
	await expect(detail).toContainText("Split such a task into steps with a check after each");
	await expect(detail.getByTestId("hotspot-rule")).toContainText(
		"Rule: 10 or more changes in one session → split the task.",
	);
	await expect(detail.getByTestId("hotspot-open-file")).toBeEnabled();
	await shot(panel, "session-insights/s7", "hotspots");
	await hotspots.getByTestId("hotspots-note").click();
	const rules = page.getByTestId("hotspots-note-text");
	await expect(rules).toContainText("Rules in order:");
	await expect(rules).toContainText("Nothing is applied automatically.");
	await page.keyboard.press("Escape");
	await expect(rules).toHaveCount(0);

	await showProject(panel, "findings");
	const link = findings
		.locator('[data-testid="finding-card"][data-rule="commandFailing"]')
		.getByTestId("finding-session")
		.first();
	await link.click();
	const session = await expectShown(panel, STATS_SESSIONS.second.id);
	await expectSection(panel, "trace");
	await expect(session.locator('[data-testid="trace-row"][data-selected="true"]')).toHaveAttribute(
		"data-kind",
		"tool",
	);
});

test("patterns, a slice comparison by model and a step-aligned diff of two sessions", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedSequenceSessions(workspace);
	await enterDefaultWorkspace(page);
	const [first] = SEQUENCE_SESSIONS.sonnet;
	const [other] = SEQUENCE_SESSIONS.gpt;
	await expect(restoredChatTab(page, SEQUENCE_SESSIONS.sonnet[3].id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: SEQUENCE_ROWS });
	await hideAuxiliaryWorkbench(page);

	await expect(panel.getByTestId("hub-nav-sequences")).toHaveText("Patterns");
	await showProject(panel, "sequences");
	const stats = panel.getByTestId("stats-view");
	const sequences = stats.getByTestId("sequences-view");
	await expect(stats.getByTestId("stats-progress")).toHaveCount(0);
	await expect(sequences.getByTestId("sequences-scope")).toContainText(
		"7 sessions with calls · 44 calls",
	);
	const loop = sequences.locator(
		'[data-testid="sequence-cell"][data-source="read"][data-target="read"]',
	);
	await expect(loop).toHaveAttribute("data-loop", "true");
	await loop.click();
	const detail = sequences.getByTestId("sequence-detail");
	await expect(detail).toHaveAttribute("data-source", "read");
	await expect(detail.getByTestId("sequence-session")).toHaveCount(4);
	await expect(
		detail.getByTestId("sequence-example-step").filter({ hasText: "src/date.test.ts" }),
	).toHaveAttribute("data-pair", "true");
	await shot(panel, "session-insights/s8", "sequences-matrix");

	await sequences.getByTestId("sequences-view-map").click();
	const map = sequences.getByTestId("process-map");
	await expect(map).toBeVisible();
	await expect(map.locator(".react-flow__node")).toHaveCount(5);
	await expect(map.locator('[data-testid="process-edge"][data-loop]')).toHaveCount(1);
	await expect(sequences.getByTestId("sequence-chain").first()).toBeVisible();
	await shot(panel, "session-insights/s8", "sequences-map");

	await sequences.getByTestId("sequences-view-errors").click();
	const errors = sequences.getByTestId("sequence-errors");
	await expect(
		errors.locator('[data-testid="sequence-flow-outcome"][data-key="recovered"]'),
	).toContainText("recovered within 3 steps");
	await expect(
		errors.locator('[data-testid="sequence-failing-row"][data-key="bun test date"]'),
	).toContainText("4");
	await expect(errors.getByTestId("sequence-flow-example")).toContainText("bun test date");
	await shot(panel, "session-insights/s8", "sequences-errors");

	await showProject(panel, "ab");
	const compare = stats.getByTestId("compare-view");
	await expect(compare).toHaveAttribute("data-by", "model");
	await expect(compare.getByTestId("compare-side-a")).toContainText(SEQUENCE_MODELS.sonnet);
	await expect(compare.getByTestId("compare-side-b")).toContainText(SEQUENCE_MODELS.gpt);
	const calls = compare.locator('[data-testid="compare-row"][data-metric="toolCalls"]');
	await expect(calls).toHaveAttribute("data-verdict", "same");
	await expect(calls.getByTestId("compare-verdict")).toHaveText("not distinguishable");
	const failed = compare.locator('[data-testid="compare-row"][data-metric="failedShare"]');
	await expect(failed).toHaveAttribute("data-verdict", "better");
	await expect(failed.getByTestId("compare-range")).toContainText(/95%: −\d/);
	await expect(failed.getByTestId("compare-interval")).toBeVisible();
	await expect(compare.getByTestId("compare-sessions")).toHaveAttribute(
		"data-metric",
		"failedShare",
	);
	await shot(panel, "session-insights/s8", "compare");

	await showProject(panel, "sequences");
	await expect(sequences.getByTestId("sequence-errors")).toBeVisible();

	await showProject(panel, "sessions");
	await insightsRow(panel, first.id).getByTestId("session-insights-pick").click();
	await expect(panel.getByTestId("session-insights-selection-bar")).toContainText(first.title);
	await insightsRow(panel, other.id).getByTestId("session-insights-pick").click();
	await panel.getByTestId("session-insights-selection-compare").click();
	await expect(comparison(panel, first.id, other.id)).toHaveAttribute("aria-current", "page");
	await expect(comparison(panel, first.id, other.id)).toHaveText(`${first.title} ↔ ${other.title}`);
	await expect(page.locator(EXTENSION_TAB)).toHaveCount(1);
	const diff = panel.getByTestId("compare-panel");
	await expect(diff).toHaveAttribute("data-a", first.id);
	await expect(diff).toHaveAttribute("data-b", other.id);
	await expect(diff.getByTestId("compare-card-a")).toContainText(first.title);
	await expect(diff.getByTestId("compare-turn-pair")).toHaveCount(2);
	const columns = diff.getByTestId("compare-columns");
	await expect(columns.locator('[data-testid="align-connector"][data-op="same"]')).toHaveCount(4);
	await expect(columns.locator('[data-testid="align-connector"][data-op="similar"]')).toHaveCount(
		1,
	);
	const onlyA = columns.locator('[data-testid="align-row"][data-op="onlyA"]');
	await expect(onlyA).toHaveCount(2);
	await expect(onlyA.first()).toContainText("src/date.test.ts");
	await expect(columns.locator('[data-testid="align-row"][data-op="onlyB"]').first()).toContainText(
		"parseDate",
	);
	await shot(diff, "session-insights/s8", "session-diff");

	await onlyA.first().getByTestId("align-step-a").click();
	const session = await expectShown(panel, first.id);
	await expectSection(panel, "trace");
	await expect(session.locator('[data-testid="trace-row"][data-selected="true"]')).toHaveAttribute(
		"data-kind",
		"tool",
	);
	await expect(comparison(panel, first.id, other.id)).not.toHaveAttribute("aria-current", "page");
	await comparison(panel, first.id, other.id).click();
	await expect(diff).toHaveAttribute("data-a", first.id);
});

test("faceted search finds a failing lint call across sessions and opens the session's analysis at it", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedStatsSessions(workspace);
	await enterDefaultWorkspace(page);
	await expect(restoredChatTab(page, STATS_SESSIONS.bridge.id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: STATS_ROWS });
	await hideAuxiliaryWorkbench(page);

	const search = panel.getByTestId("session-insights-search");
	await panel.getByTestId("hub-nav-sessions").focus();
	await page.keyboard.press("/");
	await expect(search).toBeFocused();
	await search.pressSequentially("model:");
	const suggestions = page.getByTestId("session-insights-search-suggestions");
	const model = suggestions.locator(
		'[data-testid="session-insights-search-suggestion"][data-key="model"]',
	);
	await expect(model).toHaveCount(2);
	await expect(model.first()).toHaveAttribute("data-value", "anthropic/claude-sonnet-4-5");
	await expect(model.first()).toHaveAttribute("aria-selected", "true");
	await expect(suggestions).toContainText("claude-bridge/claude-sonnet-4-5");
	const view = panel.getByTestId("insights-search-view");
	await expect(view.getByTestId("insights-search-idle")).toBeVisible();
	await shot(page, "session-insights/s9", "suggestions");

	await search.fill("tool:bash error:yes lint");
	await expect(suggestions).toHaveCount(0);
	await expect(panel.getByTestId("hub-crumbs").locator("li").last()).toHaveText("Search results");
	await expect(panel.getByTestId("hub-nav-sessions")).not.toHaveAttribute("aria-current", "page");
	const status = view.getByTestId("insights-search-status");
	await expect(status).toHaveAttribute("data-phase", "done");
	await expect(view.getByTestId("insights-search-count")).toHaveText("3 events · 2 sessions");
	await expect(view.getByTestId("insights-search-chip")).toHaveCount(2);
	const groups = view.getByTestId("insights-search-group");
	await expect(groups).toHaveCount(2);
	await expect(groups.first()).toHaveAttribute("data-session-id", STATS_SESSIONS.second.id);
	await expect(groups.first().getByTestId("insights-search-group-matches")).toHaveText("2 matches");
	const hits = view.getByTestId("insights-search-hit");
	await expect(hits).toHaveCount(3);
	const first = hits.first();
	await expect(first).toHaveAttribute("data-kind", "tool");
	await expect(first).toHaveAttribute("data-error", "true");
	await expect(first.getByTestId("insights-search-hit-text")).toHaveText("bun run lint");
	await expect(first.getByTestId("insights-search-mark")).toHaveText("lint");
	await expect(first.getByTestId("insights-search-hit-error")).toContainText("Unexpected any");
	const facet = (key: string, value: string) =>
		view.locator(
			`[data-testid="insights-search-facet"][data-key="${key}"] [data-testid="insights-search-facet-value"][data-value="${value}"]`,
		);
	await expect(facet("tool", "bash").getByTestId("insights-search-facet-count")).toHaveText("3");
	await expect(facet("error", "yes").getByTestId("insights-search-facet-count")).toHaveText("3");
	await expect(facet("error", "yes").locator("input")).toBeChecked();
	await expect(
		facet("model", "anthropic/claude-sonnet-4-5").getByTestId("insights-search-facet-count"),
	).toHaveText("3");
	await shot(panel, "session-insights/s9", "results");

	await panel.getByTestId("session-insights-scope-all").click();
	await expect(view.getByTestId("insights-search-status")).toHaveAttribute("data-phase", "done");
	await expect(
		view.locator('[data-testid="insights-search-facet"][data-key="project"]'),
	).toBeVisible();
	await expect(
		view.locator('[data-testid="insights-search-hint"][data-key="project"]'),
	).toBeVisible();
	await shot(panel, "session-insights/s9", "results-all-projects");
	await panel.getByTestId("session-insights-scope-project").click();
	await expect(
		view.locator('[data-testid="insights-search-facet"][data-key="project"]'),
	).toHaveCount(0);

	await facet("error", "yes").click();
	await expect(search).toHaveValue("tool:bash lint");
	await expect(view.getByTestId("insights-search-count")).toHaveText("6 events · 2 sessions");
	await facet("error", "yes").click();
	await expect(search).toHaveValue("tool:bash lint error:yes");
	await expect(view.getByTestId("insights-search-count")).toHaveText("3 events · 2 sessions");

	await search.focus();
	await page.keyboard.press("End");
	await page.keyboard.press("ArrowDown");
	await expect(first).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(hits.nth(1)).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await expect(first).toBeFocused();
	const eventId = await first.getAttribute("data-event-id");
	await page.keyboard.press("Enter");
	const session = await expectShown(panel, STATS_SESSIONS.second.id);
	const selected = session.locator('[data-testid="trace-row"][data-selected="true"]');
	await expect(selected).toHaveAttribute("data-kind", "tool");
	await expect(selected).toHaveAttribute("data-event-id", eventId ?? "");
});

const NETWORK_RESOURCE =
	/\b(?:src|href)\s*=\s*["']?\s*(?:https?:|\/\/)|url\(\s*["']?\s*https?:|@import|<link\b/i;

async function exportAs(
	page: Page,
	session: Locator,
	kind: "html" | "trace" | "fixture",
	screenshot?: string,
	after: "close" | "open" = "close",
): Promise<string> {
	await session.getByTestId("session-insights-export").click();
	await page.locator(`[data-testid="session-insights-export-item"][data-kind="${kind}"]`).click();
	const dialog = page.getByTestId("session-insights-export-dialog");
	await expect(dialog).toHaveAttribute("data-kind", kind);
	await expect(dialog.getByTestId("session-insights-export-masking")).toBeVisible();
	await expect(dialog.getByTestId("session-insights-export-labels")).not.toBeChecked();
	if (screenshot) await shot(dialog, "session-insights/s10", `${screenshot}-options`);
	await dialog.getByTestId("session-insights-export-run").click();
	const path = dialog.getByTestId("session-insights-export-path");
	await expect(path).toBeVisible();
	await expect(dialog.getByTestId("session-insights-export-open")).toBeVisible();
	if (screenshot) await shot(dialog, "session-insights/s10", `${screenshot}-done`);
	const written = (await path.textContent()) ?? "";
	await dialog
		.getByTestId(
			after === "open" ? "session-insights-export-open" : "session-insights-export-close",
		)
		.click();
	await expect(dialog).toHaveCount(0);
	return written;
}

test("labels filter the list and cut the comparison; exports write a masked page, a Chrome trace and a fixture to Artifacts", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedExportSessions(workspace);
	await enterDefaultWorkspace(page);
	const { deploy, docs } = EXPORT_SESSIONS;
	await expect(restoredChatTab(page, deploy.id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: [deploy.id, docs.id] });
	await hideAuxiliaryWorkbench(page);

	const row = insightsRow(panel, deploy.id);
	await row.getByTestId("session-insights-labels").click();
	const editor = page.getByTestId("session-insights-labels-editor");
	await expect(editor).toBeVisible();
	await expect(editor.getByTestId("session-insights-label-suggestion").first()).toBeVisible();
	await expect(editor.getByTestId("session-insights-label-input")).toBeFocused();
	await page.keyboard.type("good");
	await page.keyboard.press("Enter");
	await editor.getByTestId("session-insights-note-input").fill("Clean deploy; reuse as a fixture.");
	await shot(editor, "session-insights/s10", "labels-editor");
	await editor.getByTestId("session-insights-labels-save").click();
	await expect(editor).toHaveCount(0);
	await expect(row.getByTestId("session-insights-label")).toHaveText(["good"]);
	await expect(insightsRow(panel, docs.id).getByTestId("session-insights-label")).toHaveCount(0);

	await panel.getByTestId("session-insights-label-filter").click();
	await page
		.locator('[data-testid="session-insights-label-filter-item"][data-label="good"]')
		.click();
	await expect(panel.getByTestId("session-insights-filter")).toContainText(
		"Label: good · 1 session",
	);
	await expect(panel.getByTestId("session-insights-row")).toHaveCount(1);
	await expect(row).toBeVisible();
	await shot(panel, "session-insights/s10", "labels-list");
	await panel.getByTestId("session-insights-filter-clear").click();
	await expect(insightsRow(panel, docs.id)).toBeVisible();

	await showProject(panel, "ab");
	const compare = panel.getByTestId("stats-view").getByTestId("compare-view");
	await compare.getByTestId("compare-by-label").click();
	await expect(compare).toHaveAttribute("data-by", "label");
	await expect(compare.getByTestId("compare-side-a")).toContainText("A · good");
	await expect(compare.getByTestId("compare-side-a")).toContainText("n = 1");
	await expect(compare.getByTestId("compare-side-b")).toContainText("B · the rest");
	await shot(panel, "session-insights/s10", "compare-by-label");

	await showProject(panel, "sessions");
	const session = await openAnalysis(panel, deploy.id);
	await expect(session.getByTestId("session-insights-session-label")).toHaveText(["good"]);
	await session.getByTestId("session-insights-session-note").hover();
	await expect(page.getByRole("tooltip")).toHaveText("Clean deploy; reuse as a fixture.");
	await shot(
		session.getByTestId("session-insights-header"),
		"session-insights/s10",
		"session-header",
	);

	const htmlPath = await exportAs(page, session, "html", "export-html");
	expect(htmlPath).toMatch(/^\.thinkrail\/context\/session-insights\/.+\.html$/);
	const html = readFileSync(join(workspace.worktreePath, htmlPath), "utf8");
	expect(html).toContain("Deploy the staging site");
	expect(html).not.toMatch(NETWORK_RESOURCE);
	expect(html).not.toContain(PLANTED_SECRET);
	expect(html).not.toContain("E2EPLANTEDSECRETVALUE");
	expect(html).not.toContain("ops@example.com");
	expect(html).not.toContain("Clean deploy; reuse as a fixture.");
	const viewer = await page.context().newPage();
	await viewer.setViewportSize({ width: 1100, height: 900 });
	await viewer.goto(pathToFileURL(join(workspace.worktreePath, htmlPath)).href);
	await viewer.getByRole("button", { name: "Expand all" }).click();
	await expect(viewer.locator("details.tool").first()).toHaveAttribute("open", "");
	await shot(viewer, "session-insights/s10", "exported-html-light");
	await viewer.emulateMedia({ colorScheme: "dark" });
	await shot(viewer, "session-insights/s10", "exported-html-dark");
	await viewer.close();

	const tracePath = await exportAs(page, session, "trace", "export-trace");
	expect(tracePath).toMatch(/\.trace\.json$/);
	const trace = JSON.parse(readFileSync(join(workspace.worktreePath, tracePath), "utf8")) as {
		traceEvents: { ph: string; name: string }[];
	};
	expect(trace.traceEvents.length).toBeGreaterThan(5);
	expect(trace.traceEvents.map((event) => event.ph)).toEqual(
		expect.arrayContaining(["M", "X", "C"]),
	);
	expect(JSON.stringify(trace)).not.toContain("E2EPLANTEDSECRETVALUE");

	const fixturePath = await exportAs(page, session, "fixture", "export-fixture", "open");
	expect(fixturePath).toMatch(/\/fixtures\/[a-z0-9-]+\/$/);
	const sessionFile = join(workspace.worktreePath, fixturePath, "session.jsonl");
	expect(existsSync(sessionFile)).toBe(true);
	expect(readFileSync(sessionFile, "utf8")).not.toContain("E2EPLANTEDSECRETVALUE");
	expect(existsSync(join(workspace.worktreePath, fixturePath, "workspace"))).toBe(false);

	const artifacts = page.getByTestId("artifacts-panel");
	await expect(artifacts.getByTestId("artifacts-view")).toHaveAttribute("data-view", "list");
	await expect(
		artifacts.locator(`[data-testid="artifact-row"][data-path="${fixturePath}session.jsonl"]`),
	).toBeVisible();
});

const PROJECT_VIEWS = [
	["overview", "Overview"],
	["sessions", "Sessions"],
	["findings", "What to do"],
	["usage", "Usage and cost"],
	["hotspots", "Hotspots"],
	["sequences", "Patterns"],
	["ab", "A/B"],
] as const;

test("the hub's navigation lists the project's views with What to do's badge, and keeps its place across a tab switch and a reload", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedStatsSessions(workspace);
	await enterDefaultWorkspace(page);
	const chatTab = restoredChatTab(page, STATS_SESSIONS.bridge.id);
	await expect(chatTab).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: STATS_ROWS });
	const nav = panel.getByTestId("hub-nav");
	for (const [view, label] of PROJECT_VIEWS)
		await expect(nav.getByTestId(`hub-nav-${view}`)).toContainText(label);
	await expect(nav).toContainText("Project · sample-project");
	await expect(nav).toContainText("Open sessions");
	await expect(nav).toContainText("Sessions you open show here.");
	await expect(nav).toContainText("Comparisons");
	await expect(nav).toContainText("Tick two sessions to compare them.");
	await expect(nav.getByTestId("hub-nav-close-sessions")).toHaveCount(0);
	await expect(nav.getByTestId("hub-nav-close-comparisons")).toHaveCount(0);

	await expect(panel.getByTestId("session-insights-table")).toBeVisible();

	const badge = nav.getByTestId("hub-nav-findings").getByTestId("hub-findings-badge");
	await expect(badge).toBeVisible();
	await badge.hover();
	await expect(page.getByRole("tooltip")).toContainText(/\d+ findings · /);
	await showProject(panel, "findings");
	const stats = panel.getByTestId("stats-view");
	const findings = stats.getByTestId("findings-view");
	await expect(findings).toBeVisible();
	await expect(stats.getByTestId("stats-progress")).toHaveCount(0);
	const cards = findings.locator('[data-testid="finding-card"][data-hidden="false"]');
	const before = await cards.count();
	await expect(badge.locator('[aria-hidden="true"]')).toHaveText(String(before));
	await findings
		.locator('[data-testid="finding-card"][data-rule="rework"]')
		.getByTestId("finding-hide")
		.click();
	await expect(badge.locator('[aria-hidden="true"]')).toHaveText(String(before - 1));
	await shot(panel, "session-insights/list", "hub-findings");

	await showProject(panel, "usage");
	await expect(stats.getByTestId("usage-view")).toBeVisible();
	await showProject(panel, "sessions");
	const session = await openAnalysis(panel, STATS_SESSIONS.second.id);
	await showSection(panel, "trace");
	const failing = session
		.locator('[data-testid="trace-row"][data-kind="tool"][data-error="true"]')
		.first();
	await failing.click();
	await expect(failing).toHaveAttribute("data-selected", "true");
	const picked = await failing.getAttribute("data-event-id");
	const selected = session.locator('[data-testid="trace-row"][data-selected="true"]');
	await showProject(panel, "sessions");
	await openAnalysis(panel, STATS_SESSIONS.first.id);
	await expectSection(panel, "overview");
	await openSession(nav, STATS_SESSIONS.second.id).click();
	await expectShown(panel, STATS_SESSIONS.second.id);
	await expectSection(panel, "trace");
	await expect(selected).toHaveAttribute("data-event-id", picked ?? "");

	await chatTab.click();
	await expect(panel).toHaveCount(0);
	await hubTab(page).click();
	await expectShown(panel, STATS_SESSIONS.second.id);
	await expectSection(panel, "trace");
	await expect(selected).toHaveAttribute("data-event-id", picked ?? "");
	await expect(nav.getByTestId("hub-nav-session")).toHaveCount(2);

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(hubTab(page)).toHaveAttribute("data-active", "true");
	await expect(nav.getByTestId("hub-nav-session")).toHaveCount(2);
	await expect(openSession(nav, STATS_SESSIONS.first.id)).toHaveText(STATS_SESSIONS.first.title);
	await expectShown(panel, STATS_SESSIONS.second.id);
	await expectSection(panel, "trace");
	await expect(selected).toHaveAttribute("data-event-id", picked ?? "");
	await expect(badge.locator('[aria-hidden="true"]')).toHaveText(String(before - 1));
	await showProject(panel, "sessions");
	await expect(panel.getByTestId("session-insights-table")).toBeVisible();
});

test("ticked sessions compare as A and B, survive a scope switch, and figure tooltips let clicks through", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedSequenceSessions(workspace);
	await enterDefaultWorkspace(page);
	const [first, second] = SEQUENCE_SESSIONS.sonnet;
	const [other] = SEQUENCE_SESSIONS.gpt;
	await expect(restoredChatTab(page, SEQUENCE_SESSIONS.sonnet[3].id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: SEQUENCE_ROWS });

	await showProject(panel, "ab");
	const compare = panel.getByTestId("stats-view").getByTestId("compare-view");
	await expect(compare.getByTestId("compare-side-a")).toContainText(SEQUENCE_MODELS.sonnet);
	await compare.getByTestId("compare-swap").click();
	await expect(compare.getByTestId("compare-side-a")).toContainText(SEQUENCE_MODELS.gpt);
	await expect(compare.getByTestId("compare-side-b")).toContainText(SEQUENCE_MODELS.sonnet);
	await compare.getByTestId("compare-pick-a").click();
	await expect(
		page.locator(`[data-testid="compare-option"][data-key="${SEQUENCE_MODELS.sonnet}"]`),
	).toHaveAttribute("data-disabled", "");
	await page.keyboard.press("Escape");

	await showProject(panel, "sessions");
	const firstRow = insightsRow(panel, first.id);
	const otherRow = insightsRow(panel, other.id);
	const secondRow = insightsRow(panel, second.id);
	await expect(firstRow.getByTestId("session-insights-pick")).toHaveCSS("opacity", "0");
	await firstRow.hover();
	await expect(firstRow.getByTestId("session-insights-pick")).toHaveCSS("opacity", "1");
	await firstRow.getByTestId("session-insights-pick").click();
	const bar = panel.getByTestId("session-insights-selection-bar");
	await expect(bar).toContainText("1 session selected");
	await expect(bar.getByTestId("session-insights-selection-compare")).toBeDisabled();
	await otherRow.getByTestId("session-insights-calls").locator("button").focus();
	await page.keyboard.press(" ");
	await expect(bar).toContainText("2 sessions selected");
	const chips = bar.getByTestId("session-insights-selection-chip");
	await expect(chips.nth(0)).toHaveAttribute("data-session-id", first.id);
	await expect(chips.nth(1)).toHaveAttribute("data-session-id", other.id);
	await bar.getByTestId("session-insights-selection-swap").click();
	await expect(chips.nth(0)).toHaveAttribute("data-session-id", other.id);
	await bar.getByTestId("session-insights-selection-swap").click();
	await expect(chips.nth(0)).toHaveAttribute("data-session-id", first.id);

	await secondRow.getByTestId("session-insights-pick").click();
	await expect(bar).toContainText("3 sessions selected");
	await expect(bar).toContainText("Pick exactly two");
	await expect(bar.getByTestId("session-insights-selection-compare")).toBeDisabled();
	await secondRow.getByTestId("session-insights-pick").click();

	const groups = panel.getByTestId("session-insights-group");
	const rows = panel.getByTestId("session-insights-row");
	await panel.getByTestId("session-insights-scope-all").click();
	await expect(groups.first()).toBeVisible();
	await expect(bar).toContainText("2 sessions selected");
	await panel.getByTestId("session-insights-scope-project").click();
	await expect(groups).toHaveCount(0);
	await expect(rows).toHaveCount(SEQUENCE_ROWS.length);
	await expect(bar).toContainText("2 sessions selected");
	await shot(panel, "session-insights/list", "selection-bar");

	const rowsInOrder = panel.getByTestId("session-insights-row");
	await rowsInOrder.nth(2).getByTestId("session-insights-cost").hover();
	await expect(page.getByRole("tooltip")).toBeVisible();
	const below = rowsInOrder.nth(3);
	await below.getByTestId("session-insights-pick").click({ force: true });
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await expect(below.getByTestId("session-insights-pick")).toBeChecked();
	await below.getByTestId("session-insights-pick").click();

	await rowsInOrder.nth(2).getByTestId("session-insights-pick").focus();
	await page.keyboard.press("End");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await expect(
		rowsInOrder.nth(2).getByTestId("session-insights-cost").locator("button"),
	).toBeFocused();
	await expect(page.getByRole("tooltip")).toBeVisible();
	const covered = rowsInOrder.nth(1).getByTestId("session-insights-tokens").locator("button");
	await covered.click();
	await expect(covered).toBeFocused();

	await firstRow.getByTestId("session-insights-pick").focus();
	await page.keyboard.press("Escape");
	await expect(bar).toHaveCount(0);
	await firstRow.getByTestId("session-insights-pick").click();
	await otherRow.getByTestId("session-insights-pick").click();
	await otherRow.getByTestId("session-insights-pick").focus();
	await page.keyboard.press("Enter");
	await expect(comparison(panel, first.id, other.id)).toHaveAttribute("aria-current", "page");
	const diff = panel.getByTestId("compare-panel");
	await expect(diff).toHaveAttribute("data-a", first.id);
	await expect(diff).toHaveAttribute("data-b", other.id);
	await expect(diff.getByTestId("compare-card-a")).toContainText(first.title);
});

test("a session opens on an Overview whose cards lead into its sections; each open session keeps its place and Compare with… adds a comparison", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedInsightsSessions(workspace);
	const { priced, unpriced } = INSIGHTS_SESSIONS;
	try {
		await enterDefaultWorkspace(page);
		await expect(restoredChatTab(page, priced.id)).toBeVisible();
		const panel = await openInsightsPanel(page, { rows: INSIGHTS_ROWS });
		const session = await openAnalysis(panel, priced.id);
		await expectSection(panel, "overview");

		const header = session.getByTestId("session-insights-header");
		await expect
			.poll(() => header.evaluate((element) => element.scrollWidth <= element.clientWidth))
			.toBe(true);
		await session.getByTestId("session-insights-session-cost").hover();
		await expect(
			page.locator('[data-testid="session-insights-figure"][data-metric="cost"]').first(),
		).toContainText("Recorded by pi");

		const overview = session.getByTestId("session-insights-overview");
		await expect(overview.getByTestId("overview-happened")).toBeVisible();
		await expect(overview.getByTestId("overview-cost")).toContainText("$0.42");
		await expect(overview.getByTestId("overview-errors-summary")).toContainText("1 failure");
		await expect(overview.getByTestId("overview-context")).toBeVisible();
		await expect(overview.getByTestId("overview-files")).toBeVisible();
		await expect(overview.getByTestId("overview-subagents")).toBeVisible();
		await shot(page, "session-insights/overview", "overview");

		await overview.getByTestId("overview-link-errors").click();
		await expectSection(panel, "errors");
		await expect(session.getByTestId("errors-chain").first()).toBeVisible();
		await showSection(panel, "overview");
		await overview.getByTestId("overview-link-cost").click();
		await expectSection(panel, "cost");
		await expect(session.getByTestId("cost-view")).toBeVisible();

		await showSection(panel, "trace");
		const failing = session.locator(
			'[data-testid="trace-row"][data-kind="tool"][data-error="true"]',
		);
		await failing.click();
		await expect(failing).toHaveAttribute("data-selected", "true");
		await showProject(panel, "sessions");
		await expect(openSession(panel, priced.id)).toHaveAttribute("data-shown", "false");
		await openAnalysis(panel, unpriced.id);
		await expectSection(panel, "overview");
		await openSession(panel, priced.id).click();
		await expectShown(panel, priced.id);
		await expectSection(panel, "trace");
		await expect(failing).toHaveAttribute("data-selected", "true");

		await showSection(panel, "overview");
		await overview.getByTestId("overview-link-findings").click();
		await expect(panel.getByTestId("hub-nav-findings")).toHaveAttribute("aria-current", "page");
		await expect(panel.getByTestId("stats-view")).toHaveAttribute("data-section", "findings");
		await expect(openSession(panel, priced.id)).toHaveAttribute("data-shown", "false");
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(1);

		await openSession(panel, priced.id).click();
		await expectSection(panel, "overview");
		await panel.getByTestId("hub-crumbs").getByRole("button", { name: "sample-project" }).click();
		await expect(panel.getByTestId("hub-nav-findings")).toHaveAttribute("aria-current", "page");
		await openSession(panel, priced.id).click();
		await expectShown(panel, priced.id);
		await session.getByTestId("session-insights-compare-with").click();
		const picker = page.getByTestId("compare-picker");
		await expect(picker).toBeVisible();
		await expect(picker.getByTestId("compare-picker-option")).toHaveCount(2);
		await picker.getByTestId("compare-picker-search").fill("changelog");
		await expect(picker.getByTestId("compare-picker-option")).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(comparison(panel, priced.id, unpriced.id)).toHaveAttribute("aria-current", "page");
		const diff = panel.getByTestId("compare-panel");
		await expect(diff).toHaveAttribute("data-a", priced.id);
		await expect(diff).toHaveAttribute("data-b", unpriced.id);
		await expect(panel.getByTestId("hub-crumbs").locator("li").last()).toHaveText(
			`${priced.title} ↔ ${unpriced.title}`,
		);
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(1);
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("Open in new tab moves an open session or comparison out of the hub into its own tab, whose Insights crumb leads back", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	const { delegationDir } = seedInsightsSessions(workspace);
	const { priced, unpriced, delegating } = INSIGHTS_SESSIONS;
	try {
		await enterDefaultWorkspace(page);
		await expect(restoredChatTab(page, priced.id)).toBeVisible();
		const panel = await openInsightsPanel(page, { rows: INSIGHTS_ROWS });
		await hideAuxiliaryWorkbench(page);
		await openAnalysis(panel, delegating.id);
		await showProject(panel, "sessions");
		const inHub = await openAnalysis(panel, priced.id);
		await showSection(panel, "trace");
		const failing = inHub.locator('[data-testid="trace-row"][data-kind="tool"][data-error="true"]');
		await failing.click();
		await expect(failing).toHaveAttribute("data-selected", "true");

		await inHub.getByTestId("hub-open-in-tab").click();
		const own = ownTab(page, priced.title);
		await expect(own).toHaveAttribute("data-active", "true");
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(2);
		const session = page.getByTestId("session-insights-session");
		await expect(session).toHaveAttribute("data-session-id", priced.id);
		await expect(session.getByTestId("session-insights-section-trace")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(
			session.locator('[data-testid="trace-row"][data-kind="tool"][data-error="true"]'),
		).toHaveAttribute("data-selected", "true");
		await expect(session.getByTestId("hub-open-in-tab")).toHaveCount(0);
		const crumb = session.getByTestId("hub-link");
		await expect(crumb).toHaveText("Insights");
		await shot(page, "session-insights/hub", "own-tab");
		await session.getByTestId("session-insights-section-files").click();
		await expect(session.getByTestId("session-insights-section-files")).toHaveAttribute(
			"aria-selected",
			"true",
		);

		await crumb.click();
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expect(openSession(panel, priced.id)).toHaveCount(0);
		await expect(panel.getByTestId("hub-nav-session")).toHaveCount(1);
		await expect(panel.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
		await own.click();
		await expect(session.getByTestId("session-insights-section-files")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await session.getByTestId("session-insights-compare-with").click();
		const picker = page.getByTestId("compare-picker");
		await picker.getByTestId("compare-picker-search").fill("changelog");
		await expect(picker.getByTestId("compare-picker-option")).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expect(comparison(panel, priced.id, unpriced.id)).toHaveAttribute("aria-current", "page");
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(2);

		await panel.getByTestId("hub-open-in-tab").click();
		const pair = ownTab(page, `${priced.title} ↔ ${unpriced.title}`);
		await expect(pair).toHaveAttribute("data-active", "true");
		await expect(page.locator(EXTENSION_TAB)).toHaveCount(3);
		const diff = page.getByTestId("compare-panel");
		await expect(diff).toHaveAttribute("data-a", priced.id);
		await expect(diff).toHaveAttribute("data-b", unpriced.id);
		await page.getByTestId("hub-link").click();
		await expect(hubTab(page)).toHaveAttribute("data-active", "true");
		await expect(panel.getByTestId("hub-nav-compare")).toHaveCount(0);
		await expect(panel.getByTestId("hub-nav-overview")).toHaveAttribute("aria-current", "page");
	} finally {
		rmSync(delegationDir, { recursive: true, force: true });
	}
});

test("× closes an open session or comparison, Close all closes the rest, and in a narrow tab the navigation is a menu", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1920, height: 1080 });
	await openFixtureProject(page);
	const workspace = await defaultWorkspace();
	seedSequenceSessions(workspace);
	await enterDefaultWorkspace(page);
	const [date, time, url] = SEQUENCE_SESSIONS.sonnet;
	const [gpt] = SEQUENCE_SESSIONS.gpt;
	await expect(restoredChatTab(page, SEQUENCE_SESSIONS.sonnet[3].id)).toBeVisible();
	const panel = await openInsightsPanel(page, { rows: SEQUENCE_ROWS });
	await hideAuxiliaryWorkbench(page);
	const nav = panel.getByTestId("hub-nav");
	const sessions = nav.getByTestId("hub-nav-session");
	const pairs = nav.getByTestId("hub-nav-compare");
	const closeSession = (sessionId: string) =>
		nav.locator(`[data-testid="hub-nav-close"][data-session-id="${sessionId}"]`);
	const closePair = (a: string, b: string) =>
		nav.locator(`[data-testid="hub-nav-close"][data-a="${a}"][data-b="${b}"]`);
	const tick = async (...ids: readonly string[]) => {
		for (const id of ids) await insightsRow(panel, id).getByTestId("session-insights-pick").click();
		await panel.getByTestId("session-insights-selection-compare").click();
	};

	for (const item of [date, time, url]) {
		await showProject(panel, "sessions");
		await openAnalysis(panel, item.id);
	}
	await showProject(panel, "hotspots");
	await showProject(panel, "sessions");
	await tick(date.id, gpt.id);
	await showProject(panel, "sessions");
	await panel.getByTestId("session-insights-selection-clear").click();
	await tick(time.id, url.id);
	await expect(sessions).toHaveCount(3);
	await expect(pairs).toHaveCount(2);
	await expect(comparison(nav, time.id, url.id)).toHaveAttribute("aria-current", "page");
	await expect(closeSession(url.id)).toHaveAccessibleName(`Close “${url.title}”`);
	await shot(panel, "session-insights/hub", "items");

	await closePair(time.id, url.id).click();
	await expect(pairs).toHaveCount(1);
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");
	await openSession(nav, time.id).click();
	await closeSession(date.id).click();
	await expect(sessions).toHaveCount(2);
	await expectShown(panel, time.id);
	await closeSession(time.id).click();
	await expect(sessions).toHaveCount(1);
	await expect(panel.getByTestId("session-insights-session")).toHaveCount(0);
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");

	await comparison(nav, date.id, gpt.id).click();
	await expect(nav.getByTestId("hub-nav-close-sessions")).toHaveText("Close all");
	await nav.getByTestId("hub-nav-close-sessions").click();
	await expect(sessions).toHaveCount(0);
	await expect(nav).toContainText("Sessions you open show here.");
	await expect(nav.getByTestId("hub-nav-close-sessions")).toHaveCount(0);
	await expect(panel.getByTestId("compare-panel")).toBeVisible();
	await nav.getByTestId("hub-nav-close-comparisons").click();
	await expect(pairs).toHaveCount(0);
	await expect(nav).toContainText("Tick two sessions to compare them.");
	await expect(panel.getByTestId("compare-panel")).toHaveCount(0);
	await expect(panel.getByTestId("hub-nav-sessions")).toHaveAttribute("aria-current", "page");

	await openAnalysis(panel, date.id);
	await page.setViewportSize({ width: 700, height: 900 });
	await expect(panel).toHaveAttribute("data-layout", "narrow");
	await expect(nav).toHaveCount(0);
	const menu = panel.getByTestId("hub-menu");
	await expect(menu).toHaveText(`sample-project${date.title}`);
	await menu.click();
	const menuNav = page.getByTestId("hub-nav");
	await expect(menuNav).toBeVisible();
	await expect(openSession(menuNav, date.id)).toHaveAttribute("data-shown", "true");
	await shot(page, "session-insights/hub", "narrow-menu");
	await menuNav.getByTestId("hub-nav-section-trace").click();
	await expect(menuNav).toHaveCount(0);
	await expect(panel.getByTestId("session-insights-section-body")).toHaveAttribute(
		"data-section",
		"trace",
	);
	await menu.click();
	await menuNav.getByTestId("hub-nav-ab").click();
	await expect(menuNav).toHaveCount(0);
	await expect(panel.getByTestId("stats-view")).toHaveAttribute("data-section", "ab");
	await expect(menu).toHaveText("sample-projectA/B");

	await page.setViewportSize({ width: 1920, height: 1080 });
	await expect(panel).toHaveAttribute("data-layout", "wide");
	await expect(nav.getByTestId("hub-nav-ab")).toHaveAttribute("aria-current", "page");
	await expect(openSession(nav, date.id)).toHaveAttribute("data-shown", "false");
});
