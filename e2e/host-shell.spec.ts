import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import type { ShellSshOptions, SurfaceEnvelope } from "@thinkrail/contracts";
import { openFixtureProject, resetApp } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { E2E_FIXTURE_REPO, E2E_OWNER_TOKEN } from "./fixtures/paths";
import { shot } from "./fixtures/screenshots";
import { E2eWire } from "./fixtures/wire";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
function laneOrigin(): string {
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("host-shell.spec needs the project's host baseURL");
	return `http://localhost:${new URL(baseURL).port}`;
}

interface Harness {
	readonly api: string;
	readonly secondHostId: string;
	readonly staleHostId: string;
	readonly child: ChildProcess;
}

/** The desktop's real host registry (`apps/desktop/src/hosts`), run beside the lane host; see the harness. */
async function startHarness(mode: "servers" | "alone"): Promise<Harness> {
	const child = spawn(
		resolveBunExecutable(),
		[
			join(rootDir, "e2e/fixtures/hostShellHarness.ts"),
			laneOrigin(),
			E2E_OWNER_TOKEN,
			join(rootDir, "apps/web/dist"),
			E2E_FIXTURE_REPO,
			mode,
		],
		{ cwd: rootDir, stdio: ["ignore", "pipe", "inherit"] },
	);
	return new Promise((resolve, reject) => {
		let text = "";
		const timer = setTimeout(
			() => reject(new Error(`the harness did not start:\n${text}`)),
			60_000,
		);
		child.stdout?.on("data", (chunk: Buffer) => {
			text += chunk.toString();
			const match = /^ready (\d+) (\S+) (\S+)$/m.exec(text);
			if (match?.[1] && match[2] && match[3]) {
				clearTimeout(timer);
				resolve({
					api: `http://127.0.0.1:${match[1]}`,
					secondHostId: match[2],
					staleHostId: match[3],
					child,
				});
			}
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`the harness exited (${code}):\n${text}`));
		});
	});
}

async function callHarness(harness: Harness, method: string, arg?: unknown): Promise<unknown> {
	const response = await fetch(harness.api, {
		method: "POST",
		body: JSON.stringify({ method, arg }),
	});
	return response.json();
}

/** Stands in for the desktop's two preloads: the host-list bridge in the page, a `postMessage` surface bridge in frames. */
async function installBridges(page: Page, harness: Harness): Promise<void> {
	await page.exposeFunction("__e2eHostShell", (method: string, arg?: unknown) =>
		callHarness(harness, method, arg),
	);
	await page.addInitScript((shellOrigin: string) => {
		const call = (method: string, arg?: unknown) =>
			(
				globalThis as unknown as { __e2eHostShell: (m: string, a?: unknown) => Promise<unknown> }
			).__e2eHostShell(method, arg);
		const define = (name: string, value: unknown) =>
			Object.defineProperty(globalThis, name, { value: Object.freeze(value), enumerable: false });
		if (window === window.top) {
			const listeners = new Set<(state: unknown) => void>();
			let last = "";
			let preloads = 0;
			setInterval(() => {
				void call("getState").then((state) => {
					const text = JSON.stringify(state);
					if (text === last) return;
					last = text;
					for (const listener of listeners) listener(state);
				});
			}, 150);
			define("__THINKRAIL_NATIVE_HOST_SHELL__", {
				getState: () => call("getState"),
				subscribe: (listener: (state: unknown) => void) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				select: (hostId: string) => call("select", hostId),
				addByLink: () => call("addByLink"),
				sshHosts: () => call("sshHosts"),
				addBySsh: (_alias: string, options?: ShellSshOptions) => call("addBySsh", options),
				cancelAdd: () => call("cancelAdd"),
				update: (hostId: string) => call("update", hostId),
				remove: (hostId: string) => call("remove", hostId),
				surfacePreload: async () => `preload ${++preloads}`,
				surfaceShown: () => {},
			});
			return;
		}
		if (window.parent !== window.top) return;
		const listeners = new Set<(data: unknown, origin: string) => void>();
		window.addEventListener("message", (event) => {
			if (event.source !== window.parent) return;
			for (const listener of listeners) listener(event.data, event.origin);
		});
		define("__THINKRAIL_NATIVE_SURFACE__", {
			shellOrigin,
			post: (envelope: SurfaceEnvelope) => {
				if (envelope.message.type === "route") {
					void call("routeChanged", { origin: location.origin, route: envelope.message.route });
				}
				window.parent.postMessage(envelope, shellOrigin);
			},
			subscribe: (listener: (data: unknown, origin: string) => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		});
	}, laneOrigin());
}

test.describe("the desktop shell over several hosts", () => {
	let harness: Harness | undefined;

	test.beforeEach(async () => {
		await resetApp();
		const wire = await E2eWire.connect(Number(new URL(laneOrigin()).port));
		try {
			await wire.request("project.open", { path: E2E_FIXTURE_REPO });
		} finally {
			wire.close();
		}
		harness = await startHarness(
			test.info().title.includes("without servers") ? "alone" : "servers",
		);
	});

	test.afterEach(async () => {
		harness?.child.kill("SIGTERM");
		harness = undefined;
	});

	test("the tree shows every host, switching keeps the first surface's tab, and another release needs an update", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const tree = page.getByTestId("host-tree");
		const local = tree.locator('[data-testid="host-section"][data-host-id="local"]');
		const second = tree.locator(
			`[data-testid="host-section"][data-host-id="${harness.secondHostId}"]`,
		);
		const stale = tree.locator(
			`[data-testid="host-section"][data-host-id="${harness.staleHostId}"]`,
		);
		await expect(local).toHaveAttribute("data-status", "connected");
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await expect(stale).toHaveAttribute("data-status", "needs-update");
		await expect(stale.getByTestId("host-status")).toHaveText("Needs update");

		const localSurface = page.frameLocator(
			'[data-testid="host-surface"][data-host-id="local"] iframe',
		);
		const project = local.getByTestId("host-project").filter({ hasText: "sample-project" });
		await expect(project).toBeVisible({ timeout: 30_000 });
		await expect(localSurface.getByTestId("left-nav")).toBeHidden();
		await project.click();
		await localSurface
			.getByTestId("welcome-action")
			.filter({ hasText: "Work in project folder" })
			.click();
		await expect(localSurface.getByTestId("center-tabs")).toBeVisible();
		await expect(localSurface.getByTestId("left-nav")).toHaveCount(0);
		const terminalTab = localSurface
			.getByRole("tablist", { name: "center group tabs" })
			.getByRole("tab", { name: /^Terminal/ });
		await localSurface.getByTestId("new-terminal").first().click();
		await expect(terminalTab).toHaveCount(1);
		const openedTab = await terminalTab.textContent();
		const localFrame = page.frame({
			url: (url) => url.origin === laneOrigin() && url.pathname === "/",
		});
		if (!localFrame) throw new Error("no local surface frame");
		await localFrame.evaluate(() => {
			(globalThis as Record<string, unknown>).__keptAlive = true;
		});

		await second.getByTestId("host-select").click();
		await expect(second).toHaveAttribute("data-active", "true");
		const secondSurface = page.locator(
			`[data-testid="host-surface"][data-host-id="${harness.secondHostId}"]`,
		);
		await expect(secondSurface).toHaveAttribute("data-visible", "true");
		await expect(
			page.locator('[data-testid="host-surface"][data-host-id="local"]'),
		).toHaveAttribute("data-visible", "false");
		await expect(
			page
				.frameLocator(`[data-testid="host-surface"][data-host-id="${harness.secondHostId}"] iframe`)
				.getByTestId("welcome"),
		).toBeVisible({ timeout: 30_000 });

		await stale.getByTestId("host-select").click();
		await expect(page.getByTestId("host-status-card")).toHaveAttribute(
			"data-status",
			"needs-update",
		);
		await expect(page.getByTestId("host-mismatch")).toContainText("0.0.1-stale");
		await shot(page, "host-shell", "needs-update");

		await local.getByTestId("host-select").click();
		await expect(
			page.locator('[data-testid="host-surface"][data-host-id="local"]'),
		).toHaveAttribute("data-visible", "true");
		await expect(terminalTab).toHaveCount(1);
		await expect(terminalTab).toHaveText(openedTab ?? "");
		await shot(page, "host-shell", "local-surface");
		expect(
			await localFrame.evaluate(() => (globalThis as Record<string, unknown>).__keptAlive),
		).toBe(true);
	});

	test("a remote host's page stays the same page after it moves and another host is selected or removed", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const section = (hostId: string) =>
			page.locator(`[data-testid="host-section"][data-host-id="${hostId}"]`);
		const second = section(harness.secondHostId);
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await second.getByTestId("host-select").click();
		const frame = page.locator(
			`[data-testid="host-surface"][data-host-id="${harness.secondHostId}"] iframe`,
		);
		const surface = frame.contentFrame();
		await expect(surface.getByTestId("welcome")).toBeVisible({ timeout: 30_000 });
		await surface.locator("html").evaluate(() => {
			(globalThis as Record<string, unknown>).__keptAlive = true;
		});
		await second.getByTestId("host-project").click();
		await expect
			.poll(() => surface.locator("html").evaluate(() => location.hash))
			.toContain("projects");

		await section("local").getByTestId("host-select").click();
		await expect(section("local")).toHaveAttribute("data-active", "true");
		await second.getByTestId("host-select").click();
		await section(harness.staleHostId).getByTestId("host-remove").click();
		await page.getByTestId("remove-host-confirm").click();
		await expect(section(harness.staleHostId)).toHaveCount(0);
		await expect(second).toHaveAttribute("data-active", "true");
		expect(
			await surface
				.locator("html")
				.evaluate(() => (globalThis as Record<string, unknown>).__keptAlive),
		).toBe(true);
	});

	test("a native page is not made anew when a later read of its preload differs", async ({
		page,
	}) => {
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.addInitScript(() => {
			if (window !== window.top) return;
			class StandInWebview extends HTMLElement {
				webviewId = null;
				on() {}
				executeJavascript() {}
				toggleHidden() {}
			}
			customElements.define("electrobun-webview", StandInWebview);
		});
		await page.goto(`${laneOrigin()}/shell.html`);
		const local = page.locator(
			'[data-testid="host-surface"][data-host-id="local"] electrobun-webview',
		);
		await expect(local).toHaveCount(1);
		await local.evaluate((element) => element.setAttribute("data-kept", ""));
		const stale = page.locator(
			`[data-testid="host-section"][data-host-id="${harness.staleHostId}"]`,
		);
		await expect(stale).toHaveAttribute("data-status", "needs-update");
		await page
			.locator(`[data-testid="host-section"][data-host-id="${harness.secondHostId}"]`)
			.getByTestId("host-remove")
			.click();
		await page.getByTestId("remove-host-confirm").click();
		await expect(page.getByTestId("host-section")).toHaveCount(2);
		await expect(local).toHaveAttribute("data-kept", "");
	});

	test("a native page fills the window, whatever size Electrobun gives its element", async ({
		page,
	}) => {
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.addInitScript(() => {
			if (window !== window.top) return;
			class StandInWebview extends HTMLElement {
				webviewId = null;
				on() {}
				executeJavascript() {}
				toggleHidden() {}
			}
			customElements.define("electrobun-webview", StandInWebview);
			document.addEventListener("DOMContentLoaded", () => {
				const style = document.createElement("style");
				style.textContent = "electrobun-webview { display: block; width: 800px; height: 300px; }";
				document.head.prepend(style);
			});
		});
		await page.goto(`${laneOrigin()}/shell.html`);
		const surface = page.locator('[data-testid="host-surface"][data-host-id="local"]');
		const native = surface.locator("electrobun-webview");
		await expect(native).toHaveCount(1);
		const area = await surface.boundingBox();
		expect(area?.height).toBeGreaterThan(300);
		expect(await native.boundingBox()).toEqual(area);
		await page.setViewportSize({ width: 1500, height: 1000 });
		const wider = await surface.boundingBox();
		expect(wider?.height).toBeGreaterThan(area?.height ?? 0);
		expect(await native.boundingBox()).toEqual(wider);
	});

	test("a native page resized while hidden gets a new size once it is shown", async ({ page }) => {
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.addInitScript(() => {
			if (window !== window.top) return;
			let next = 1;
			class StandInWebview extends HTMLElement {
				webviewId: number | null = null;
				connectedCallback() {
					this.webviewId = next++;
					this.id = `electrobun-webview-${this.webviewId}`;
					new ResizeObserver(() => {
						if (this.dataset.shown === "true") {
							this.dataset.heights = `${this.dataset.heights ?? ""} ${this.clientHeight}`;
						}
					}).observe(this);
				}
				on() {}
				executeJavascript() {}
				toggleHidden(hidden: boolean) {
					this.dataset.shown = String(!hidden);
				}
			}
			customElements.define("electrobun-webview", StandInWebview);
		});
		await page.goto(`${laneOrigin()}/shell.html`);
		const surface = page.locator('[data-testid="host-surface"][data-host-id="local"]');
		const native = surface.locator("electrobun-webview");
		await expect(native).toHaveAttribute("data-shown", "true");
		await callHarness(harness, "select", harness.secondHostId);
		await expect(native).toHaveAttribute("data-shown", "false");
		await native.evaluate((element) => element.removeAttribute("data-heights"));
		await page.setViewportSize({ width: 1100, height: 640 });
		await callHarness(harness, "select", "local");
		await expect(native).toHaveAttribute("data-shown", "true");
		await expect(native).toHaveAttribute("data-heights", / 639 640$/);
		expect(await native.boundingBox()).toEqual(await surface.boundingBox());
	});

	test("a host that was off when the shell opened shows its page once it is back, also after a failed load", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await callHarness(harness, "stopSecond");
		await callHarness(harness, "select", harness.secondHostId);
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const second = page.locator(
			`[data-testid="host-section"][data-host-id="${harness.secondHostId}"]`,
		);
		const surface = page.locator(
			`[data-testid="host-surface"][data-host-id="${harness.secondHostId}"]`,
		);
		await expect(second).toHaveAttribute("data-status", "unreachable", { timeout: 30_000 });
		await expect(page.getByTestId("host-status-card")).toBeVisible();

		let broken = 0;
		await page.route(
			(url) => url.pathname.startsWith("/assets/") && url.origin !== laneOrigin(),
			(route) => {
				broken += 1;
				return route.abort();
			},
		);
		await callHarness(harness, "startSecond");
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 60_000 });
		await expect.poll(() => broken).toBeGreaterThan(0);
		await page.unrouteAll();
		await callHarness(harness, "stopSecond");
		await expect(second).toHaveAttribute("data-status", "unreachable", { timeout: 30_000 });
		await callHarness(harness, "startSecond");
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 60_000 });
		await expect(surface.locator("iframe").contentFrame().getByTestId("welcome")).toBeVisible({
			timeout: 30_000,
		});
	});

	test("adding over SSH asks before an older ThinkRail is replaced, and ends on the command that keeps it running", async ({
		page,
	}) => {
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		await page.getByTestId("add-server").click();
		await page.getByTestId("add-server-mode-ssh").click();
		await page.getByTestId("add-server-ssh-host").click();
		await page.getByTestId("add-server-submit").click();
		await expect(page.getByTestId("add-server-error")).toContainText("0.4.0 → 0.5.0");
		await expect(page.getByTestId("add-server-submit")).toHaveText("Update and add");
		await page.getByTestId("add-server-submit").click();
		await expect(page.getByTestId("keep-running-command")).toHaveText(
			"sudo loginctl enable-linger dana",
		);
		await page.getByTestId("keep-running-done").click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
	});

	test("an error of the Link tab is gone when the SSH tab opens", async ({ page }) => {
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		await page.getByTestId("add-server").click();
		const link = page.getByTestId("add-server-link");
		await expect(link).toBeEditable();
		await link.fill("https://example.test/join");
		await expect(link).toHaveValue("https://example.test/join");
		await page.getByTestId("add-server-submit").click();
		await expect(page.getByTestId("add-server-error")).toBeVisible();
		await page.getByTestId("add-server-mode-ssh").click();
		await expect(page.getByTestId("add-server-error")).toHaveCount(0);
		await page.getByTestId("add-server-mode-link").click();
		await expect(page.getByTestId("add-server-error")).toHaveCount(0);
	});

	test("without servers the page keeps its project list, and the Hosts column comes and goes with the servers", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const surface = page.locator('[data-testid="host-surface"][data-host-id="local"] iframe');
		const app = surface.contentFrame();
		const column = page.getByTestId("host-tree");
		const project = app
			.getByTestId("left-nav")
			.getByTestId("project-name")
			.filter({ hasText: "sample-project" });
		const expectProjectMenu = async () => {
			await project.click({ button: "right" });
			await expect(app.getByTestId("project-menu-rename")).toBeVisible();
			await expect(app.getByTestId("project-menu-close")).toBeVisible();
			await page.keyboard.press("Escape");
		};
		await expect(project).toBeVisible({ timeout: 30_000 });
		await expect(column).toHaveCount(0);
		await expectProjectMenu();

		await project.click();
		await app.getByTestId("welcome-action").filter({ hasText: "Work in project folder" }).click();
		await app.getByTestId("new-terminal").first().click();
		const terminalTab = app
			.getByRole("tablist", { name: "center group tabs" })
			.getByRole("tab", { name: /^Terminal/ });
		await expect(terminalTab).toHaveCount(1);
		await app.locator("html").evaluate(() => {
			(globalThis as Record<string, unknown>).__keptAlive = true;
		});

		await app.getByTestId("open-settings").click();
		await app.getByTestId("settings-nav-people").click();
		await app.getByTestId("settings-add-server").click();
		await expect(page.getByRole("dialog")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await app.locator("html").press("Escape");
		await expect(app.getByRole("dialog")).toHaveCount(0);

		await app.getByTestId("open-search").click();
		await app.getByTestId("search-input").fill("add server");
		await app.getByTestId("search-row").filter({ hasText: "Add server…" }).click();
		await page.getByTestId("add-server-link").fill("https://example.test/join");
		await page.getByTestId("add-server-submit").click();
		const second = column.getByTestId("host-section").nth(1);
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 30_000 });

		await column
			.locator('[data-testid="host-section"][data-host-id="local"]')
			.getByTestId("host-select")
			.click();
		await expect(terminalTab).toHaveCount(1);
		await expect(project).toHaveCount(0);
		await app.getByTestId("tool-rail-projects").click();
		await expectProjectMenu();
		await app.getByTestId("tool-rail-projects").click();
		await expect(project).toBeHidden();

		await second.getByTestId("host-remove").click();
		await page.getByTestId("remove-host-confirm").click();
		await expect(column).toHaveCount(0);
		await expect(project).toBeVisible();
		await expect(terminalTab).toHaveCount(1);
		expect(
			await app.locator("html").evaluate(() => (globalThis as Record<string, unknown>).__keptAlive),
		).toBe(true);
	});

	test("without servers the project home shows Projects; with one, Projects a person opened stays open after a reload", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const app = page.frameLocator('[data-testid="host-surface"][data-host-id="local"] iframe');
		const column = page.getByTestId("host-tree");
		const projects = app.getByTestId("left-nav");
		const savedPanes = () =>
			app
				.locator("html")
				.evaluate(() => localStorage.getItem("react-resizable-panels:thinkrail-shell-welcome"));
		await expect(projects).toBeVisible({ timeout: 30_000 });
		const added = (await callHarness(harness, "addByLink")) as { hostId: string };
		await column
			.locator('[data-testid="host-section"][data-host-id="local"]')
			.getByTestId("host-select")
			.click();
		await expect(projects).toBeHidden();
		await expect.poll(savedPanes).toContain('"layout":[0,');
		await app.getByTestId("tool-rail-projects").click();
		await expect(projects).toBeVisible();
		await expect.poll(savedPanes).not.toContain('"layout":[0,');
		await app.locator("html").evaluate(() => location.reload());
		await expect(app.getByTestId("open-settings")).toBeVisible({ timeout: 30_000 });
		await expect(column.getByTestId("host-project").first()).toBeVisible();
		await expect(projects).toBeVisible();

		await app.getByTestId("tool-rail-projects").click();
		await expect(projects).toBeHidden();
		await callHarness(harness, "remove", added.hostId);
		await expect(column).toHaveCount(0);
		await expect(projects).toBeVisible();
	});

	test("a server's selected project lists its workspaces as soon as it is opened", async ({
		page,
	}) => {
		test.setTimeout(120_000);
		if (!harness) throw new Error("no harness");
		await installBridges(page, harness);
		await page.goto(`${laneOrigin()}/shell.html`);
		const second = page.locator(
			`[data-testid="host-section"][data-host-id="${harness.secondHostId}"]`,
		);
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await second.getByTestId("host-select").click();
		const project = second.getByTestId("host-project");
		await expect(project).toBeVisible({ timeout: 30_000 });
		await project.click();
		await expect(project).toHaveAttribute("data-active", "true");
		await expect(second.getByTestId("host-workspace").first()).toBeVisible({ timeout: 30_000 });
	});
});

test("in the desktop, Projects hidden on Home stays hidden at the next start, where the page has another origin", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const key = (name: string) => `stable:${name}`;
		Object.defineProperty(globalThis, "__THINKRAIL_STABLE_PREFERENCES__", {
			value: {
				getItem: (name: string) => sessionStorage.getItem(key(name)),
				setItem: (name: string, value: string) => sessionStorage.setItem(key(name), value),
				removeItem: (name: string) => sessionStorage.removeItem(key(name)),
			},
		});
		localStorage.clear();
	});
	await openFixtureProject(page);
	const projects = page.getByTestId("left-nav");
	await expect(projects).toBeVisible();
	await page.getByTestId("tool-rail-projects").click();
	await expect(projects).toBeHidden();
	await expect
		.poll(() =>
			page.evaluate(() =>
				sessionStorage.getItem("stable:react-resizable-panels:thinkrail-shell-welcome"),
			),
		)
		.toContain('"layout":[0,');
	await page.reload();
	await expect(page.getByTestId("welcome-shell-layout")).toBeVisible();
	await expect(projects).toBeHidden();
	await page.getByTestId("tool-rail-projects").click();
	await expect(projects).toBeVisible();
});
