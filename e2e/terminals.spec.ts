import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import { INITIAL_TERMINAL_TAB_KEY } from "@thinkrail/contracts";
import {
	activeWorktreeRow,
	closeSettings,
	createWorkspaceViaDialog,
	openFixtureProject,
	openSettingsSection,
	openTerminal,
	pseudoBackgroundColor,
	revealFirstProjectWorkspaces,
	runInTerminal,
	visibleTerminal,
	visibleTerminalScreen,
	waitTerminalReady,
	worktreeRow,
	worktreeRows,
} from "./fixtures/app";

const ESC = "\u001b";
const CURSOR_POSITION_REPLY = new RegExp(`^${ESC}\\[\\d+;\\d+R$`);
const CURSOR_POSITION_QUERY_COMMAND = [
	'python3 -c "import os,select,termios,tty;',
	"old=termios.tcgetattr(0); tty.setraw(0); os.write(1,b'\\x1b[6n');",
	"ready=select.select([0],[],[],2)[0]; reply=os.read(0,64) if ready else b'NO_REPLY';",
	"termios.tcsetattr(0,termios.TCSADRAIN,old); print('TR_DSR_CONSUMED='+repr(reply))\"",
].join(" ");

test("a workspace opens a terminal automatically, rooted in the worktree, with working I/O", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await expect(worktreeRows(page)).toHaveCount(1);

	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await waitTerminalReady(page);
	const term = visibleTerminalScreen(page);

	await runInTerminal(page, 'basename "$(pwd)"');
	await expect(term).toContainText("workspace-1");

	await runInTerminal(page, "echo TR_MARKER_IO");
	await expect(term).toContainText("TR_MARKER_IO");
});

test("a shell start failure explains recovery and retries the same tab", async ({ page }) => {
	const failure =
		"Couldn’t start PowerShell 7 (pwsh.exe). Make sure it is installed and available to ThinkRail.";
	let attachFailuresRemaining = 0;
	let holdNextSuccess = false;
	let heldSuccessId: string | undefined;
	let browserSocket: WebSocketRoute | undefined;
	let releaseFailure: (() => void) | undefined;
	let releaseRetryFailure: (() => void) | undefined;
	let releaseSuccess: (() => void) | undefined;
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		browserSocket = ws;
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
				if (attachFailuresRemaining > 0 && frame.method === "terminal.attach" && frame.id) {
					const response = JSON.stringify({ id: frame.id, ok: false, error: failure });
					if (attachFailuresRemaining === 2) releaseFailure = () => ws.send(response);
					else releaseRetryFailure = () => ws.send(response);
					attachFailuresRemaining -= 1;
					return;
				}
				if (holdNextSuccess && frame.method === "terminal.attach" && frame.id) {
					holdNextSuccess = false;
					heldSuccessId = frame.id;
				}
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as { id?: string };
				if (frame.id && frame.id === heldSuccessId) {
					releaseSuccess = () => ws.send(message);
					return;
				}
			} catch {}
			ws.send(message);
		});
	});

	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	attachFailuresRemaining = 2;
	await page.getByTestId("project-item").first().click();
	await expect(page.getByTestId("terminal-panel")).toHaveCount(0);
	await worktreeRows(page).first().getByRole("treeitem").click();
	const chatTab = page.locator('[data-testid="editor-tab"][data-kind="chat"]').getByRole("tab");
	await expect(chatTab).toBeVisible();
	await chatTab.focus();
	await expect(chatTab).toBeFocused();
	await expect.poll(() => releaseFailure !== undefined).toBe(true);
	releaseFailure?.();
	const terminal = visibleTerminal(page);
	await expect(terminal).toHaveAttribute("data-failed", "true");
	await expect(terminal.getByTestId("terminal-start-failure")).toContainText(failure);
	await expect(terminal.locator('[data-quiet-scroll-surface="terminal"]')).toHaveAttribute(
		"inert",
		"",
	);
	await expect(chatTab).toBeFocused();
	await terminal.getByTestId("terminal-open-settings").click();
	await expect(page.getByTestId("settings-terminal")).toBeVisible();
	await expect(page.getByTestId("settings-nav-terminal")).toHaveAttribute("data-active", "true");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("settings-dialog")).toHaveCount(0);

	const retryButton = terminal.getByTestId("terminal-start-retry");
	await retryButton.click();
	await expect(retryButton).toHaveAttribute("aria-disabled", "true");
	await expect.poll(() => releaseRetryFailure !== undefined).toBe(true);
	releaseRetryFailure?.();
	await expect(retryButton).toHaveAttribute("aria-disabled", "false");
	await expect(retryButton).toBeFocused();

	holdNextSuccess = true;
	await retryButton.click();
	await expect(retryButton).toHaveAttribute("aria-disabled", "true");
	await expect.poll(() => releaseSuccess !== undefined).toBe(true);
	browserSocket?.send(
		JSON.stringify({
			channel: "terminal.detached",
			data: { workspaceId: workspace.id, tabKey: INITIAL_TERMINAL_TAB_KEY },
		}),
	);
	await expect(terminal).toHaveAttribute("data-detached", "true");
	const takeBack = terminal.getByTestId("terminal-take-back");
	await expect(takeBack).toHaveAttribute("aria-disabled", "false");
	releaseSuccess?.();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 10 });
	await takeBack.click();
	await waitTerminalReady(page);
	await expect(terminal).toHaveAttribute("data-failed", "false");
	await expect(terminal.getByTestId("terminal-start-failure")).toHaveCount(0);
	await expect(terminal.locator('[data-quiet-scroll-surface="terminal"]')).not.toHaveAttribute(
		"inert",
		"",
	);
	await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused();
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
	await page.getByTestId("terminal-tab-close").click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(0);
});

test("xterm uses the shared quiet rail and directional curtains", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	const terminal = visibleTerminal(page);
	const frame = terminal.locator('[data-quiet-scroll-surface="terminal"]');
	const viewport = frame.locator(".xterm-scrollable-element");
	const scrollbar = viewport.locator(".scrollbar.vertical");
	const slider = scrollbar.locator(".slider");
	const terminalInput = terminal.locator(".xterm-helper-textarea");
	const terminalTab = page.getByTestId("terminal-tab").getByRole("tab");
	const cues = frame.getByTestId("quiet-scroll-cues");

	await runInTerminal(page, "for i in $(seq 1 80); do echo TR_SCROLL_$i; done");
	await expect(visibleTerminalScreen(page)).toContainText("TR_SCROLL_80");
	await expect(frame).toHaveAttribute("data-quiet-scroll-overflow-y", "true");
	await expect(cues).toHaveAttribute("data-scroll-top", "true");
	await expect(cues).not.toHaveAttribute("data-scroll-bottom", "true");

	await terminalTab.focus();
	await terminalTab.hover();
	await expect
		.poll(() => viewport.getAttribute("data-quiet-scroll-intent"), { timeout: 2_000 })
		.toBeNull();
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("0");
	await expect(slider).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect.poll(() => pseudoBackgroundColor(slider, "::before")).toBe("rgba(0, 0, 0, 0)");
	await expect
		.poll(async () => {
			const [trackBox, sliderBox] = await Promise.all([
				scrollbar.boundingBox(),
				slider.boundingBox(),
			]);
			return trackBox?.width === sliderBox?.width;
		})
		.toBe(true);

	const html = page.locator("html");
	const originalContrast = await html.getAttribute("data-theme-contrast");
	await html.evaluate((node) => node.setAttribute("data-theme-contrast", "high"));
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
	await expect(scrollbar).toHaveCSS("pointer-events", "auto");
	await expect(scrollbar).toHaveCSS("z-index", "11");
	await expect.poll(() => pseudoBackgroundColor(slider, "::before")).not.toBe("rgba(0, 0, 0, 0)");
	await html.evaluate((node, contrast) => {
		if (contrast) node.setAttribute("data-theme-contrast", contrast);
		else node.removeAttribute("data-theme-contrast");
	}, originalContrast);
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("0");
	await expect.poll(() => pseudoBackgroundColor(slider, "::before")).toBe("rgba(0, 0, 0, 0)");

	await terminalInput.focus();
	await expect(viewport).toHaveAttribute("data-quiet-scroll-intent", "");
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
	await expect(scrollbar).toHaveCSS("pointer-events", "auto");
	await terminalTab.focus();
	await terminalTab.hover();
	await expect
		.poll(() => viewport.getAttribute("data-quiet-scroll-intent"), { timeout: 2_000 })
		.toBeNull();
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("0");

	await frame.hover({ position: { x: 20, y: 20 } });
	await expect(viewport).toHaveAttribute("data-quiet-scroll-intent", "");
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
	await slider.hover();
	await expect(slider).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect
		.poll(() => slider.evaluate((node) => getComputedStyle(node, "::before").width))
		.toBe("6px");

	const [frameBox, sliderBox] = await Promise.all([frame.boundingBox(), slider.boundingBox()]);
	if (!frameBox || !sliderBox) throw new Error("terminal scrollbar has no geometry");
	await page.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2);
	await page.mouse.down();
	await page.mouse.move(frameBox.x - 8, sliderBox.y + sliderBox.height / 2);
	await expect(slider).toHaveClass(/active/);
	await expect(viewport).toHaveAttribute("data-quiet-scroll-intent", "");
	await expect(slider).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
	await page.mouse.up();

	await terminalTab.focus();
	await terminalTab.hover();
	await expect
		.poll(() => viewport.getAttribute("data-quiet-scroll-intent"), { timeout: 2_000 })
		.toBeNull();
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("0");
	await page.emulateMedia({ forcedColors: "active" });
	await expect.poll(() => scrollbar.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
	await expect(scrollbar).toHaveCSS("pointer-events", "auto");
	await page.emulateMedia({ forcedColors: "none" });

	await page.emulateMedia({ reducedMotion: "reduce" });
	await expect(scrollbar).toHaveCSS("transition-duration", "0s");
	await expect
		.poll(() => slider.evaluate((node) => getComputedStyle(node, "::before").transitionDuration))
		.toBe("0s");
	await page.emulateMedia({ reducedMotion: "no-preference" });

	await frame.hover({ position: { x: 20, y: 20 } });
	await page.mouse.wheel(0, -10_000);
	await expect(cues).toHaveAttribute("data-scroll-bottom", "true");
});

test("terminals are workspace-scoped and survive workspace switches", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "echo TR_WS1_BUFFER");
	await expect(visibleTerminalScreen(page)).toContainText("TR_WS1_BUFFER");

	await createWorkspaceViaDialog(page);
	await expect(worktreeRows(page)).toHaveCount(2);
	await waitTerminalReady(page);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await expect(visibleTerminalScreen(page)).not.toContainText("TR_WS1_BUFFER");

	await worktreeRow(page, "workspace-1").getByRole("treeitem").click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await expect(visibleTerminalScreen(page)).toContainText("TR_WS1_BUFFER");
});

test("multiple terminals per workspace keep independent buffers and can be closed", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);

	await waitTerminalReady(page);
	await runInTerminal(page, "echo TR_ONE");
	await expect(visibleTerminalScreen(page)).toContainText("TR_ONE");

	await openTerminal(page);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(2);
	await runInTerminal(page, "echo TR_TWO");
	await expect(visibleTerminalScreen(page)).toContainText("TR_TWO");
	await expect(visibleTerminalScreen(page)).not.toContainText("TR_ONE");

	await page.getByTestId("terminal-tab").nth(0).click();
	await expect(visibleTerminalScreen(page)).toContainText("TR_ONE");
	await expect(visibleTerminalScreen(page)).not.toContainText("TR_TWO");

	await page.getByTestId("terminal-tab-close").nth(1).click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await page.getByTestId("terminal-tab-close").click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(0);
	await page.getByTestId("new-terminal").first().click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await expect(
		page.getByTestId("center-group").filter({ has: page.getByTestId("terminal-tab") }),
	).toBeVisible();
	await waitTerminalReady(page);
});

test("the terminal's shell counts characters, not bytes", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const term = visibleTerminalScreen(page);

	await runInTerminal(page, "echo \"LEN=$(printf %s привет | wc -m | tr -d ' ')\"");
	await expect(term).toContainText("LEN=6");

	await runInTerminal(page, 'echo "CHARMAP=$(locale charmap)"');
	await expect(term).toContainText("CHARMAP=UTF-8");
});

test("a shell survives a trip to Project Home and back", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	await runInTerminal(page, "TR_SURVIVOR=alive");
	await runInTerminal(page, 'echo "CHECK=$TR_SURVIVOR"');
	await expect(visibleTerminalScreen(page)).toContainText("CHECK=alive");

	await page.getByTestId("project-item").first().click();
	await expect(page.getByTestId("terminal-panel")).toHaveCount(0);

	await worktreeRow(page, "workspace-1").getByRole("treeitem").click();
	await waitTerminalReady(page);
	await expect(visibleTerminalScreen(page)).toContainText("CHECK=alive");

	await runInTerminal(page, 'echo "AGAIN=$TR_SURVIVOR"');
	await expect(visibleTerminalScreen(page)).toContainText("AGAIN=alive");
});

test("historical terminal queries do not become input on remount", async ({ page }) => {
	const writes: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			const text = message.toString();
			try {
				const frame = JSON.parse(text) as {
					method?: string;
					params?: { data?: string };
				};
				if (frame.method === "terminal.write" && frame.params?.data) writes.push(frame.params.data);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => ws.send(message));
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	await runInTerminal(page, CURSOR_POSITION_QUERY_COMMAND);
	await expect(visibleTerminalScreen(page)).toContainText("TR_DSR_CONSUMED");
	await expect.poll(() => writes.some((data) => CURSOR_POSITION_REPLY.test(data))).toBe(true);
	writes.length = 0;

	await page.getByTestId("project-item").first().click();
	await worktreeRows(page).first().getByRole("treeitem").click();
	await waitTerminalReady(page);
	await expect(visibleTerminalScreen(page)).toContainText("TR_DSR_CONSUMED");
	expect(writes.filter((data) => CURSOR_POSITION_REPLY.test(data))).toEqual([]);

	await runInTerminal(page, CURSOR_POSITION_QUERY_COMMAND);
	await expect.poll(() => writes.some((data) => CURSOR_POSITION_REPLY.test(data))).toBe(true);
});

test("rapid re-entry never spawns a second shell", async ({ page }) => {
	const ptyIds = new Set<string>();
	let delayAttachMs = 0;

	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		const attachIds = new Set<string>();
		ws.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
				if (frame.method === "terminal.attach" && frame.id) attachIds.add(frame.id);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => {
			const text = message.toString();
			let frame: { id?: string; channel?: string; data?: { id?: string } } = {};
			try {
				frame = JSON.parse(text) as typeof frame;
			} catch {}
			if (frame.channel === "terminal.data" && frame.data?.id) ptyIds.add(frame.data.id);
			if (frame.id && attachIds.has(frame.id) && delayAttachMs > 0) {
				setTimeout(() => ws.send(text), delayAttachMs);
				return;
			}
			ws.send(message);
		});
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "TR_SURVIVOR=alive");
	await runInTerminal(page, 'echo "CHECK=$TR_SURVIVOR"');
	await expect(visibleTerminalScreen(page)).toContainText("CHECK=alive");

	delayAttachMs = 3000;
	for (let round = 0; round < 2; round++) {
		await page.getByTestId("project-item").first().click();
		await expect(page.getByTestId("terminal-panel")).toHaveCount(0);
		await worktreeRow(page, "workspace-1").getByRole("treeitem").click();
		await expect(visibleTerminal(page)).toHaveCount(1);
	}
	delayAttachMs = 0;
	await waitTerminalReady(page);

	await runInTerminal(page, 'echo "AFTER=$TR_SURVIVOR"');
	await expect(visibleTerminalScreen(page)).toContainText("AFTER=alive");
	expect(ptyIds.size, "exactly one shell should ever have existed for this tab").toBe(1);
});

test("a shell survives a page reload", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "TR_RELOAD=survived");
	await runInTerminal(page, 'echo "BEFORE=$TR_RELOAD"');
	await expect(visibleTerminalScreen(page)).toContainText("BEFORE=survived");

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect(activeWorktreeRow(page)).toHaveCount(1);
	await waitTerminalReady(page);

	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await runInTerminal(page, 'echo "AFTER=$TR_RELOAD"');
	await expect(visibleTerminalScreen(page)).toContainText("AFTER=survived");
});

test("a terminal's output never reaches another client", async ({ page, context }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await worktreeRow(page, "workspace-1").click();
	await waitTerminalReady(page);

	const page2 = await context.newPage();

	const framesToB: string[] = [];
	page2.on("websocket", (ws) => {
		ws.on("framereceived", (frame) => framesToB.push(frame.payload.toString()));
	});

	await page2.goto("/");
	await expect(page2.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await revealFirstProjectWorkspaces(page2);
	await worktreeRow(page2, "workspace-2").click();
	await waitTerminalReady(page2);

	await runInTerminal(page, "echo TR_SECRET_FROM_A_$((20 + 22))");
	await expect(visibleTerminalScreen(page)).toContainText("TR_SECRET_FROM_A_42");
	await runInTerminal(page2, "echo TR_SECRET_FROM_B_$((20 + 22))");
	await expect(visibleTerminalScreen(page2)).toContainText("TR_SECRET_FROM_B_42");

	expect(framesToB.some((frame) => frame.includes("TR_SECRET_FROM_B_42"))).toBe(true);

	expect(framesToB.some((frame) => frame.includes("TR_SECRET_FROM_A"))).toBe(false);

	await page2.close();
});

test("a tab says so when its shell exits", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await expect(visibleTerminal(page)).toHaveAttribute("data-exited", "false");

	await runInTerminal(page, "exit");

	await expect(visibleTerminal(page)).toHaveAttribute("data-exited", "true");
	await expect(visibleTerminalScreen(page)).toContainText(/\[process exited(?: with code \d+)?\]/);
});

test("Ctrl+C still interrupts while an input method is active", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const term = visibleTerminalScreen(page);

	await runInTerminal(page, "sleep 30");
	await expect(term).toContainText("sleep 30");

	const cdp = await page.context().newCDPSession(page);
	await visibleTerminal(page).locator(".xterm-helper-textarea").focus();
	for (const type of ["keyDown", "keyUp"] as const) {
		await cdp.send("Input.dispatchKeyEvent", {
			type,
			code: "KeyC",
			modifiers: 2,
			windowsVirtualKeyCode: 229,
		});
	}

	await runInTerminal(page, "echo TR_INTERRUPTED_$((21 + 21))");
	await expect(term).toContainText("TR_INTERRUPTED_42");
});

for (const enabled of [false, true]) {
	test(`copy on select ${enabled ? "copies after mouseup in an already-open terminal" : "leaves the clipboard untouched by default"}`, async ({
		page,
	}) => {
		await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
		await openFixtureProject(page);
		await createWorkspaceViaDialog(page);
		await waitTerminalReady(page);
		const mountedTerminal = await visibleTerminal(page).locator(".xterm").elementHandle();
		if (!mountedTerminal) throw new Error("terminal is not mounted");

		await page.getByTestId("open-settings").click();
		await page.getByTestId("settings-nav-terminal").click();
		const toggle = page.getByTestId("terminal-copy-on-select");
		await expect(toggle).toHaveAttribute("aria-checked", "false");
		try {
			if (enabled) {
				await toggle.click();
				await expect(toggle).toHaveAttribute("aria-checked", "true");
			}
			await closeSettings(page);
			expect(await mountedTerminal.evaluate((element) => element.isConnected)).toBe(true);

			const marker = "TR_SELECT_42";
			await runInTerminal(page, "echo TR_SELECT_$((21 + 21))");
			const output = visibleTerminalScreen(page)
				.locator(":scope > div")
				.filter({ hasText: /^TR_SELECT_42\s*$/ });
			await expect(output).toHaveCount(1);
			const cell = await output.evaluate((row) => {
				const firstText = document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode();
				if (!firstText) throw new Error("terminal output has no text");
				const range = document.createRange();
				range.setStart(firstText, 0);
				range.setEnd(firstText, 1);
				const box = range.getBoundingClientRect();
				return { x: box.x, y: box.y + box.height / 2, width: box.width };
			});
			const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
			await page.evaluate(() => navigator.clipboard.writeText("TR_KEEP_CLIPBOARD"));
			await page.mouse.move(cell.x + cell.width * 0.1, cell.y);
			await page.mouse.down();
			await page.mouse.move(cell.x + cell.width * marker.length, cell.y, { steps: 12 });
			// Pausing longer than the settling interval must not copy a still-held drag.
			await page.waitForTimeout(250);
			expect(await clipboard()).toBe("TR_KEEP_CLIPBOARD");
			await page.mouse.up();
			if (enabled) {
				await expect.poll(clipboard).toBe(marker);
			} else {
				await page.waitForTimeout(250);
				expect(await clipboard()).toBe("TR_KEEP_CLIPBOARD");
			}
		} finally {
			await page.mouse.up();
			if (enabled) {
				await openSettingsSection(page, "terminal");
				if ((await toggle.getAttribute("aria-checked")) === "true") {
					await page.getByTestId("settings-reset-terminal-copy-on-select").click();
					await expect(toggle).toHaveAttribute("aria-checked", "false");
				}
				await closeSettings(page);
			}
		}
	});
}

test("copy on select leaves the clipboard alone when a right-click selects a word for the menu", async ({
	page,
}) => {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await page.getByTestId("open-settings").click();
	await page.getByTestId("settings-nav-terminal").click();
	const toggle = page.getByTestId("terminal-copy-on-select");
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "true");
	try {
		await closeSettings(page);
		await runInTerminal(page, "echo TR_RIGHT_$((20 + 22))");
		const output = visibleTerminalScreen(page)
			.locator(":scope > div")
			.filter({ hasText: /^TR_RIGHT_42\s*$/ });
		await expect(output).toHaveCount(1);
		const box = await output.boundingBox();
		if (!box) throw new Error("terminal output is not laid out");
		const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
		await page.evaluate(() => navigator.clipboard.writeText("TR_KEEP_CLIPBOARD"));
		await page.mouse.click(box.x + 12, box.y + box.height / 2, { button: "right" });
		await page.waitForTimeout(250);
		await page.keyboard.press("Escape");
		expect(await clipboard()).toBe("TR_KEEP_CLIPBOARD");
	} finally {
		await openSettingsSection(page, "terminal");
		if ((await toggle.getAttribute("aria-checked")) === "true") {
			await page.getByTestId("settings-reset-terminal-copy-on-select").click();
			await expect(toggle).toHaveAttribute("aria-checked", "false");
		}
		await closeSettings(page);
	}
});

test("Ctrl+Shift+C copies the selection off macOS, Ctrl+Shift+V pastes it, neither sends ^C", async ({
	page,
}) => {
	test.skip(process.platform === "darwin", "Cmd+C copies on macOS");
	const writes: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as {
					method?: string;
					params?: { data?: string };
				};
				if (frame.method === "terminal.write" && frame.params?.data) writes.push(frame.params.data);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => ws.send(message));
	});
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const term = visibleTerminalScreen(page);
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	const writtenAfter = (mark: number) => writes.slice(mark).join("");

	await runInTerminal(page, "echo TR_COPY_$((21 + 21))");
	const output = term.locator(":scope > div").filter({ hasText: /^TR_COPY_42\s*$/ });
	await expect(output).toHaveCount(1);
	await page.evaluate(() => navigator.clipboard.writeText("TR_BEFORE"));
	const box = await output.boundingBox();
	if (!box) throw new Error("terminal row has no box");
	await page.mouse.dblclick(box.x + 4, box.y + box.height / 2);
	const copyMark = writes.length;
	await page.keyboard.press("Control+Shift+C");
	await expect.poll(clipboard).toBe("TR_COPY_42");
	const pasteMark = writes.length;
	await page.keyboard.press("Control+Shift+V");
	await expect.poll(() => writtenAfter(pasteMark)).toContain("TR_COPY_42");
	await page.keyboard.press("Control+U");

	await page.evaluate(() => navigator.clipboard.writeText("TR_UNCHANGED"));
	await page.keyboard.type("echo TR_AFTER_$((1 + 1))");
	await page.keyboard.press("Control+Shift+C");
	await page.keyboard.press("Enter");
	await expect(term.locator(":scope > div").filter({ hasText: /^TR_AFTER_2\s*$/ })).toHaveCount(1);
	expect(writtenAfter(copyMark)).not.toContain("\x03");
	expect(await clipboard()).toBe("TR_UNCHANGED");

	const interruptMark = writes.length;
	await page.keyboard.press("Control+C");
	await expect.poll(() => writtenAfter(interruptMark)).toContain("\x03");
});

test("a held Korean syllable reaches the shell before a paste or a rescued chord", async ({
	page,
}) => {
	const writes: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			const text = message.toString();
			try {
				const frame = JSON.parse(text) as {
					method?: string;
					params?: { data?: string };
				};
				if (frame.method === "terminal.write" && frame.params?.data) writes.push(frame.params.data);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => ws.send(message));
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const textarea = visibleTerminal(page).locator(".xterm-helper-textarea");
	await textarea.focus();
	const composeSyllable = (jamo: string, syllable: string) =>
		textarea.evaluate(
			(element, typed) => {
				const input = (inputType: string, data: string) =>
					element.dispatchEvent(new InputEvent("input", { inputType, data, bubbles: true }));
				input("insertText", typed.jamo);
				input("insertReplacementText", typed.syllable);
			},
			{ jamo, syllable },
		);

	const ordered = (...marks: string[]) =>
		writes.flatMap((data) => marks.filter((mark) => data.includes(mark)));
	await composeSyllable("ㄱ", "가");
	await textarea.evaluate((element) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", "XYZ");
		element.dispatchEvent(
			new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
		);
	});
	await expect.poll(() => ordered("가", "XYZ")).toEqual(["가", "XYZ"]);

	await composeSyllable("ㄴ", "나");
	const cdp = await page.context().newCDPSession(page);
	for (const type of ["keyDown", "keyUp"] as const) {
		await cdp.send("Input.dispatchKeyEvent", {
			type,
			code: "KeyU",
			modifiers: 2,
			windowsVirtualKeyCode: 229,
		});
	}
	await expect.poll(() => ordered("나", "\x15")).toEqual(["나", "\x15"]);
});

test("a shell that dies while detached is not re-attached as if alive", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	await runInTerminal(page, "(sleep 2; kill -9 $$) &");
	await page.getByTestId("project-item").first().click();
	await expect(page.getByTestId("terminal-panel")).toHaveCount(0);
	await page.waitForTimeout(3500);

	await worktreeRow(page, "workspace-1").getByRole("treeitem").click();
	const term = visibleTerminal(page);
	await expect(term).toBeVisible();

	await waitTerminalReady(page);
	await runInTerminal(page, "echo TR_REATTACH_$((7 * 6))");
	await expect(visibleTerminalScreen(page)).toContainText("TR_REATTACH_42");
});

test("a shell survives losing the connection and reconnecting", async ({ page }) => {
	let socket: WebSocketRoute | undefined;
	let socketsOpened = 0;
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		socketsOpened += 1;
		socket = ws;
		ws.connectToServer();
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	await runInTerminal(page, "TR_RECONNECT=survived");
	await runInTerminal(page, 'echo "BEFORE=$TR_RECONNECT"');
	await expect(visibleTerminalScreen(page)).toContainText("BEFORE=survived");

	expect(socketsOpened).toBe(1);
	await socket?.close();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect
		.poll(() => socketsOpened, { message: "transport should have reconnected" })
		.toBeGreaterThan(1);

	await runInTerminal(page, 'echo "AFTER=$TR_RECONNECT"');
	await expect(visibleTerminalScreen(page)).toContainText("AFTER=survived");
});

test("a terminal attach response lost with its socket is replayed exactly once", async ({
	page,
}) => {
	let createRequestId: string | undefined;
	const createRequestIds: string[] = [];
	const createdPtyIds: string[] = [];
	let droppedFirstResponse = false;

	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			const text = message.toString();
			try {
				const frame = JSON.parse(text) as { id?: string; method?: string };
				if (frame.method === "terminal.attach" && frame.id) {
					createRequestId ??= frame.id;
					createRequestIds.push(frame.id);
				}
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => {
			const text = message.toString();
			try {
				const frame = JSON.parse(text) as {
					id?: string;
					ok?: boolean;
					result?: { id?: string };
				};
				if (frame.id === createRequestId && frame.ok && frame.result?.id) {
					createdPtyIds.push(frame.result.id);
					if (!droppedFirstResponse) {
						droppedFirstResponse = true;
						void ws.close();
						return;
					}
				}
			} catch {}
			ws.send(message);
		});
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "echo TR_REPLAYED_CREATE_WORKS");
	await expect(visibleTerminalScreen(page)).toContainText("TR_REPLAYED_CREATE_WORKS");

	await expect.poll(() => createRequestIds.length).toBeGreaterThan(1);
	expect(droppedFirstResponse).toBe(true);
	expect(new Set(createRequestIds).size).toBe(1);
	expect(createdPtyIds.length).toBeGreaterThan(1);
	expect(new Set(createdPtyIds).size).toBe(1);
});

test("final shell output is delivered before exit after reconnect", async ({ page }) => {
	let firstSocket: WebSocketRoute | undefined;
	let socketsOpened = 0;
	let releaseReconnect: () => void = () => {};
	const reconnectAllowed = new Promise<void>((resolve) => {
		releaseReconnect = resolve;
	});

	await page.routeWebSocket(/\/ws(\?|$)/, async (ws) => {
		socketsOpened += 1;
		if (socketsOpened > 1) await reconnectAllowed;
		firstSocket ??= ws;
		ws.connectToServer();
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	const term = visibleTerminalScreen(page);

	await runInTerminal(page, "M=TR_FINAL; sleep 1; printf '\\n%s_%s\\n' \"$M\" DURING_DROP; exit 7");
	await expect(term).toContainText("M=TR_FINAL");
	await firstSocket?.close();
	await page.waitForTimeout(1_500);
	await expect(page.getByTestId("connection-status")).not.toHaveAttribute(
		"data-status",
		"connected",
	);

	releaseReconnect();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await expect.poll(() => socketsOpened).toBeGreaterThan(1);
	await expect(term).toContainText("TR_FINAL_DURING_DROP");
	await expect(visibleTerminal(page)).toHaveAttribute("data-exited", "true");
	await expect(term).toContainText("[process exited with code 7]");
	const screen = await term.textContent();
	const outputIndex = screen?.indexOf("TR_FINAL_DURING_DROP") ?? -1;
	const exitIndex = screen?.indexOf("[process exited with code 7]") ?? -1;
	expect(outputIndex).toBeGreaterThanOrEqual(0);
	expect(exitIndex).toBeGreaterThan(outputIndex);
});
test("a second client takes a terminal over and the first is told", async ({ page, context }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "TR_SHARED=yes");
	await runInTerminal(page, 'echo "FIRST=$TR_SHARED"');
	await expect(visibleTerminalScreen(page)).toContainText("FIRST=yes");

	const page2 = await context.newPage();
	await page2.goto("/");
	await expect(page2.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await revealFirstProjectWorkspaces(page2);
	await worktreeRows(page2).nth(0).click();
	await waitTerminalReady(page2);

	await expect(page2.getByTestId("terminal-tab")).toHaveCount(1);
	await runInTerminal(page2, 'echo "SECOND=$TR_SHARED"');
	await expect(visibleTerminalScreen(page2)).toContainText("SECOND=yes");

	await expect(visibleTerminal(page)).toHaveAttribute("data-detached", "true");
	await expect(page.getByTestId("terminal-detached-overlay")).toHaveCSS("z-index", "30");

	await page.getByTestId("terminal-take-back").click();
	await waitTerminalReady(page);
	await runInTerminal(page, 'echo "BACK=$TR_SHARED"');
	await expect(visibleTerminalScreen(page)).toContainText("BACK=yes");

	await page2.close();
});

test("closing a tab with a running process asks first", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	await runInTerminal(page, "sleep 45");
	await page.waitForTimeout(1500);

	await page.getByTestId("terminal-tab-close").first().click();
	await expect(page.getByTestId("confirm-dialog")).toBeVisible();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await page.getByRole("button", { name: "Cancel" }).click();
	await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
	await expect(page.getByTestId("terminal-tab")).toHaveAttribute("data-active", "true");
	await expect(page.getByTestId("terminal-instance")).toHaveCount(1);

	await page.getByTestId("terminal-tab-close").first().click();
	await expect(page.getByTestId("confirm-dialog")).toBeVisible();
	await page.getByTestId("terminal-close-busy-confirm").click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(0);
});

test("a rejected forced close stays correlated and permits a clean retry", async ({ page }) => {
	let rejectNextForce = true;
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		ws.onMessage((message) => {
			const text = message.toString();
			try {
				const frame = JSON.parse(text) as {
					id?: string;
					method?: string;
					params?: { force?: boolean };
				};
				if (
					rejectNextForce &&
					frame.id &&
					frame.method === "terminal.close" &&
					frame.params?.force
				) {
					rejectNextForce = false;
					ws.send(
						JSON.stringify({
							id: frame.id,
							ok: true,
							result: { closed: false, busy: true },
						}),
					);
					return;
				}
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => ws.send(message));
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await runInTerminal(page, "sleep 45");
	await page.waitForTimeout(1500);

	await page.getByTestId("terminal-tab-close").click();
	await expect(page.getByTestId("confirm-dialog")).toBeVisible();
	await page.getByTestId("terminal-close-busy-confirm").click();
	await expect(
		page.getByTestId("toast").getByText("The terminal refused the forced close"),
	).toBeVisible();
	await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);

	await page.getByTestId("terminal-tab-close").click();
	await expect(page.getByTestId("confirm-dialog")).toBeVisible();
	await page.getByRole("button", { name: "Cancel" }).click();
});

test("closing an idle tab does not ask", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await openTerminal(page);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(2);
	await runInTerminal(page, "echo TR_IDLE_$((40 + 2))");
	await expect(visibleTerminalScreen(page)).toContainText("TR_IDLE_42");

	await page.getByTestId("terminal-tab-close").nth(1).click();
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);
	await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
});

test("a terminal opened in one browser never creates placement in another", async ({
	page,
	context,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);

	const page2 = await context.newPage();
	await page2.goto("/");
	await expect(page2.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await revealFirstProjectWorkspaces(page2);
	await worktreeRows(page2).nth(0).click();
	await waitTerminalReady(page2);
	await expect(page2.getByTestId("terminal-tab")).toHaveCount(1);

	await openTerminal(page2);
	await expect(page2.getByTestId("terminal-tab")).toHaveCount(2);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);

	await waitTerminalReady(page2);
	await expect(visibleTerminal(page2)).toHaveAttribute("data-detached", "false");
	await runInTerminal(page2, "echo TR_STILL_B");
	await expect(visibleTerminalScreen(page2)).toContainText("TR_STILL_B");

	await page2.getByTestId("terminal-tab-close").nth(1).click();
	await expect(page2.getByTestId("terminal-tab")).toHaveCount(1);
	await expect(page.getByTestId("terminal-tab")).toHaveCount(1);

	await page2.close();
});

test("a shell that dies during a reclaim is not presented as alive", async ({ page, context }) => {
	let delayAttachMs = 0;
	await page.routeWebSocket(/\/ws(\?|$)/, (ws) => {
		const server = ws.connectToServer();
		const attachIds = new Set<string>();
		ws.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as { id?: string; method?: string };
				if (frame.method === "terminal.attach" && frame.id) attachIds.add(frame.id);
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => {
			const text = message.toString();
			let frame: { id?: string } = {};
			try {
				frame = JSON.parse(text) as typeof frame;
			} catch {}
			if (frame.id && attachIds.has(frame.id) && delayAttachMs > 0) {
				setTimeout(() => ws.send(text), delayAttachMs);
				return;
			}
			ws.send(message);
		});
	});

	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);

	const page2 = await context.newPage();
	await page2.goto("/");
	await expect(page2.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await revealFirstProjectWorkspaces(page2);
	await worktreeRows(page2).nth(0).click();
	await waitTerminalReady(page2);
	await expect(visibleTerminal(page)).toHaveAttribute("data-detached", "true");
	await runInTerminal(page2, "(sleep 5; kill -9 $$) &");

	delayAttachMs = 9000;
	await page.getByTestId("terminal-take-back").click();
	await expect(visibleTerminal(page)).toHaveAttribute("data-exited", "true", { timeout: 20_000 });

	await page2.close();
});

interface TerminalTextPoint {
	x: number;
	y: number;
	cellWidth: number;
}

async function terminalTextPoint(page: Page, text: string): Promise<TerminalTextPoint> {
	await expect(visibleTerminalScreen(page)).toContainText(text);
	const point = await visibleTerminalScreen(page).evaluate((rows, needle) => {
		for (const row of Array.from(rows.children)) {
			const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
			const nodes: Text[] = [];
			for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
			const content = nodes
				.map((node) => node.data)
				.join("")
				.replace(/\u00a0/g, " ");
			let offset = content.indexOf(needle);
			if (offset === -1) continue;
			for (const node of nodes) {
				if (offset < node.data.length) {
					const range = document.createRange();
					range.setStart(node, offset);
					range.setEnd(node, offset + 1);
					const rect = range.getBoundingClientRect();
					return {
						x: rect.left + rect.width / 2,
						y: rect.top + rect.height / 2,
						cellWidth: rect.width,
					};
				}
				offset -= node.data.length;
			}
		}
		return null;
	}, text);
	if (!point) throw new Error(`No terminal row shows ${text}`);
	return point;
}

test("Mod+click opens a printed URL; a plain click does not", async ({ page }) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await page.evaluate(() => {
		const opened: string[] = [];
		Object.assign(window, { trOpened: opened });
		window.open = (url?: string | URL) => {
			opened.push(String(url));
			return null;
		};
	});
	const opened = () => page.evaluate(() => (window as unknown as { trOpened: string[] }).trOpened);

	await runInTerminal(page, "printf 'TR_URL %s://%s/%s.\\n' https example.com docs");
	const point = await terminalTextPoint(page, "https://example.com/docs");
	await page.mouse.move(point.x, point.y);
	await expect(visibleTerminal(page).locator(".xterm-screen")).toHaveClass(/xterm-cursor-pointer/);
	await expect(visibleTerminal(page).locator(".xterm")).toHaveAttribute("title", /click to open/);

	await page.mouse.click(point.x, point.y);
	expect(await opened()).toEqual([]);
	await page.keyboard.down("ControlOrMeta");
	await page.mouse.click(point.x, point.y);
	await page.keyboard.up("ControlOrMeta");
	await expect.poll(opened).toEqual(["https://example.com/docs"]);

	const end = await terminalTextPoint(page, "/docs");
	await page.keyboard.down("ControlOrMeta");
	await page.mouse.move(point.x, point.y);
	await page.mouse.down();
	await page.mouse.move(end.x, end.y, { steps: 4 });
	await page.mouse.up();
	await page.keyboard.up("ControlOrMeta");
	await expect(visibleTerminal(page).locator(".xterm-selection div").first()).toBeVisible();
	expect(await opened()).toEqual(["https://example.com/docs"]);
});

test("an OSC 8 hyperlink names its real target in the hint and opens only on Mod+click", async ({
	page,
}) => {
	await openFixtureProject(page);
	await createWorkspaceViaDialog(page);
	await waitTerminalReady(page);
	await page.evaluate(() => {
		const opened: string[] = [];
		Object.assign(window, { trOpened: opened });
		window.open = (url?: string | URL) => {
			opened.push(String(url));
			return null;
		};
	});
	const opened = () => page.evaluate(() => (window as unknown as { trOpened: string[] }).trOpened);

	await runInTerminal(
		page,
		"printf '\\033]8;;https://example.com/%s\\033\\\\%s%s\\033]8;;\\033\\\\\\n' target VISIBLE _LABEL",
	);
	const point = await terminalTextPoint(page, "VISIBLE_LABEL");
	await page.mouse.move(point.x - 20, point.y);
	await page.mouse.move(point.x, point.y);
	await expect(visibleTerminal(page).locator(".xterm")).toHaveAttribute(
		"title",
		/click to open https:\/\/example\.com\/target/,
	);
	await page.mouse.click(point.x, point.y);
	expect(await opened()).toEqual([]);
	await page.keyboard.down("ControlOrMeta");
	await page.mouse.click(point.x, point.y);
	await page.keyboard.up("ControlOrMeta");
	await expect.poll(opened).toEqual(["https://example.com/target"]);
});

function terminalLinkCursor(page: Page) {
	return visibleTerminal(page).locator(".xterm-screen");
}

// xterm asks for links only when the pointer reaches a new cell, and it remembers the last cell across a
// mouseleave, so arrive from the neighbouring cell: coming back straight onto the cell the pointer left
// would find no link.
async function hoverTerminalText(page: Page, text: string): Promise<TerminalTextPoint> {
	const point = await terminalTextPoint(page, text);
	await page.mouse.move(point.x + point.cellWidth, point.y);
	await page.mouse.move(point.x, point.y);
	return point;
}

async function modClick(page: Page, point: { x: number; y: number }): Promise<void> {
	await page.keyboard.down("ControlOrMeta");
	await page.mouse.move(point.x, point.y);
	await page.mouse.down();
	await page.mouse.up();
	await page.keyboard.up("ControlOrMeta");
}

function fileTab(page: Page, name: string) {
	return page.locator('[data-testid="editor-tab"][data-kind="file"]').filter({ hasText: name });
}

function activeEditorLine(page: Page) {
	return page.locator(
		'[data-testid="editor-pane"]:visible .monaco-editor .line-numbers.active-line-number',
	);
}

function fileTreeRow(page: Page, kind: "file" | "dir", name: string) {
	return page.locator(`[data-testid="file-node"][data-kind="${kind}"]`).filter({ hasText: name });
}

const numberedLines = (count: number) =>
	`${Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

test("Mod+click on a printed location opens the file at that line; a missing path is not a link", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	mkdirSync(join(workspace.worktreePath, "src"), { recursive: true });
	writeFileSync(join(workspace.worktreePath, "src", "x.ts"), numberedLines(40));
	mkdirSync(join(workspace.worktreePath, "docs"), { recursive: true });
	writeFileSync(
		join(workspace.worktreePath, "docs", "guide.md"),
		`# Guide\n\n${numberedLines(40)}`,
	);
	await waitTerminalReady(page);

	// printf assembles each path so the echoed command line never shows it.
	await runInTerminal(page, "printf 'TR_LINKS %s/%s:3:2 %s/%s:1\\n' src x.ts missing nope.ts");
	const located = await hoverTerminalText(page, "src/x.ts:3:2");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await expect(visibleTerminal(page).locator(".xterm")).toHaveAttribute(
		"title",
		/\+click to open$/,
	);
	await hoverTerminalText(page, "missing/nope.ts:1");
	await expect(terminalLinkCursor(page)).not.toHaveClass(/xterm-cursor-pointer/);

	await page.mouse.move(located.x, located.y);
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await page.mouse.click(located.x, located.y);
	await expect(fileTab(page, "x.ts")).toHaveCount(0);
	await modClick(page, located);
	await expect(fileTab(page, "x.ts")).toBeVisible();
	await expect(activeEditorLine(page)).toHaveText("3");

	await runInTerminal(page, "printf 'TR_AGAIN %s/%s:30\\n' src x.ts");
	const again = await hoverTerminalText(page, "src/x.ts:30");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, again);
	await expect(fileTab(page, "x.ts")).toHaveCount(1);
	await expect(activeEditorLine(page)).toHaveText("30");

	await runInTerminal(page, "printf 'TR_DOC %s/%s:20\\n' docs guide.md");
	const doc = await hoverTerminalText(page, "docs/guide.md:20");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, doc);
	await expect(fileTab(page, "guide.md")).toBeVisible();
	await expect(page.getByTestId("view-toggle-code")).toHaveAttribute("data-active", "true");
	await expect(activeEditorLine(page)).toHaveText("20");
});

test("a relative path is looked up from the directory the shell is in", async ({ page }) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	mkdirSync(join(workspace.worktreePath, "sub"), { recursive: true });
	writeFileSync(join(workspace.worktreePath, "sub", "y.py"), numberedLines(5));
	await waitTerminalReady(page);

	await runInTerminal(page, "cd sub && printf 'TR_SUB %s/%s:2\\n' . y.py");
	const located = await hoverTerminalText(page, "./y.py:2");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, located);
	await expect(fileTab(page, "y.py")).toBeVisible();
	await expect(activeEditorLine(page)).toHaveText("2");
});

test("Mod+click reveals a printed folder in Files, again after a collapse, a compacted one included", async ({
	page,
}) => {
	await openFixtureProject(page);
	const workspace = await createWorkspaceViaDialog(page);
	mkdirSync(join(workspace.worktreePath, "assets", "icons"), { recursive: true });
	writeFileSync(join(workspace.worktreePath, "assets", "icons", "logo.svg"), "<svg/>\n");
	writeFileSync(join(workspace.worktreePath, "assets", "readme.txt"), "assets\n");
	mkdirSync(join(workspace.worktreePath, "media", "fonts"), { recursive: true });
	writeFileSync(join(workspace.worktreePath, "media", "fonts", "mono.woff2"), "font\n");
	await waitTerminalReady(page);

	await runInTerminal(page, "printf 'TR_DIR %s/\\n' assets");
	const folder = await hoverTerminalText(page, "assets/");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, folder);
	await expect(page.getByTestId("tool-rail-files")).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("files-mode-all")).toHaveAttribute("aria-pressed", "true");
	await expect(fileTreeRow(page, "file", "readme.txt")).toBeVisible();
	await fileTreeRow(page, "dir", "assets").click();
	await expect(fileTreeRow(page, "file", "readme.txt")).toHaveCount(0);
	const again = await hoverTerminalText(page, "assets/");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, again);
	await expect(fileTreeRow(page, "file", "readme.txt")).toBeVisible();

	// `media` holds only `fonts`, so the tree shows one compact `media/fonts` row keyed by its deepest
	// folder: revealing `media` must still open that row.
	await runInTerminal(page, "printf 'TR_COMPACT %s/\\n' media");
	const compact = await hoverTerminalText(page, "media/");
	await expect(terminalLinkCursor(page)).toHaveClass(/xterm-cursor-pointer/);
	await modClick(page, compact);
	await expect(fileTreeRow(page, "dir", "media/fonts")).toHaveAttribute("aria-expanded", "true");
	await expect(fileTreeRow(page, "file", "mono.woff2")).toBeVisible();
});
