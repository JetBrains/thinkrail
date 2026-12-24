import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { resetApp } from "./fixtures/app";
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
	readonly child: ChildProcess;
}

/** The desktop's real host registry (`apps/desktop/src/hosts`), run beside the lane host; see the harness. */
async function startHarness(): Promise<Harness> {
	const child = spawn(
		resolveBunExecutable(),
		[
			join(rootDir, "e2e/fixtures/hostShellHarness.ts"),
			laneOrigin(),
			E2E_OWNER_TOKEN,
			join(rootDir, "apps/web/dist"),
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
			const match = /^ready (\d+) (\S+)$/m.exec(text);
			if (match?.[1] && match[2]) {
				clearTimeout(timer);
				resolve({ api: `http://127.0.0.1:${match[1]}`, secondHostId: match[2], child });
			}
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`the harness exited (${code}):\n${text}`));
		});
	});
}

/** Stands in for the desktop's two preloads: the host-list bridge in the page, a `postMessage` surface bridge in frames. */
async function installBridges(page: Page, harness: Harness): Promise<void> {
	await page.exposeFunction("__e2eHostShell", async (method: string, arg?: unknown) => {
		const response = await fetch(harness.api, {
			method: "POST",
			body: JSON.stringify({ method, arg }),
		});
		return response.json();
	});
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
				addBySsh: () => call("addBySsh"),
				cancelAdd: () => call("cancelAdd"),
				update: (hostId: string) => call("update", hostId),
				remove: (hostId: string) => call("remove", hostId),
				surfacePreload: async () => null,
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
			post: (envelope: unknown) => window.parent.postMessage(envelope, shellOrigin),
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
		harness = await startHarness();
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
		const stale = tree.locator('[data-testid="host-section"][data-host-id="staleserveraaaaa"]');
		await expect(local).toHaveAttribute("data-status", "connected");
		await expect(second).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await expect(stale).toHaveAttribute("data-status", "needs-update");
		await expect(stale.getByTestId("host-status")).toHaveText("Needs update");
		await expect(stale.getByTestId("host-update")).toBeVisible();

		const localSurface = page.frameLocator(
			'[data-testid="host-surface"][data-host-id="local"] iframe',
		);
		const project = local.getByTestId("host-project").filter({ hasText: "sample-project" });
		await expect(project).toBeVisible({ timeout: 30_000 });
		await expect(localSurface.getByTestId("left-nav")).toHaveCount(0);
		await project.click();
		await localSurface
			.getByTestId("welcome-action")
			.filter({ hasText: "Work in project folder" })
			.click();
		await expect(localSurface.getByTestId("center-tabs")).toBeVisible();
		await expect(localSurface.getByTestId("tool-rail-projects")).toHaveCount(0);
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
});
