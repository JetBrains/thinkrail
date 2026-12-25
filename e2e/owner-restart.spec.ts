import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { findFreePort } from "@thinkrail/shared/freePort";
import { resolveBunExecutable } from "./fixtures/executables";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";

const rootDir = fileURLToPath(new URL("..", import.meta.url));

/** The CLI as a person starts it, answering the link it printed. */
async function startHost(dir: string, port: number) {
	const child = spawn(
		resolveBunExecutable(),
		["apps/cli/src/index.ts", "--no-open", "--port", String(port)],
		{
			cwd: rootDir,
			stdio: ["ignore", "pipe", "inherit"],
			env: {
				...process.env,
				THINKRAIL_DATA_DIR: join(dir, "data"),
				PI_CODING_AGENT_DIR: join(dir, "agent"),
				PI_OFFLINE: "1",
				THINKRAIL_NO_ANALYTICS: "1",
				THINKRAIL_OWNER_TOKEN: "",
				THINKRAIL_STATIC_DIR: join(rootDir, "apps/web/dist"),
			},
		},
	);
	const url = await new Promise<string>((resolve, reject) => {
		let text = "";
		child.stdout.on("data", (chunk: Buffer) => {
			text += chunk.toString();
			const printed = /^thinkrail → (\S+)$/m.exec(text)?.[1];
			if (printed) resolve(printed);
		});
		child.on("exit", (code) => reject(new Error(`the host exited (${code}): ${text}`)));
	});
	const stop = () =>
		new Promise<void>((resolve) => {
			child.on("exit", () => resolve());
			child.kill("SIGTERM");
		});
	return { url, stop };
}

test("after a restart the owner's open page keeps its text and opens again once another tab signs in", async ({
	browser,
}) => {
	test.setTimeout(90_000);
	const dir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-restart-"));
	mkdirSync(join(dir, "agent"));
	const port = await findFreePort(31_200, "127.0.0.1");
	let host = await startHost(dir, port);
	const context = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		context.setDefaultTimeout(15_000);
		const page = await context.newPage();
		await page.goto(host.url);
		await page.getByTestId("onboarding-skip").click();
		await page.getByTestId("analytics-consent-confirm").click();
		await page.getByTestId("open-settings").first().click();
		const search = page.getByTestId("settings-search");
		await search.fill("typed before the restart");

		const idle = await context.newPage();
		await idle.goto(`http://127.0.0.1:${port}/`);
		await expect(idle.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");

		await host.stop();
		await expect(page.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"disconnected",
		);
		await expect(page.getByTestId("access-kept")).toHaveCount(0);
		host = await startHost(dir, port);
		const kept = page.getByTestId("access-kept");
		await expect(kept).toContainText("Open the link that ThinkRail printed", { timeout: 20_000 });
		await page.keyboard.press("Escape");
		await expect(kept).toBeVisible();

		await expect(idle.getByTestId("access-kept")).toBeVisible({ timeout: 20_000 });
		await idle.keyboard.press("ControlOrMeta+k");

		const reloaded = await context.newPage();
		await reloaded.goto(`http://127.0.0.1:${port}/`);
		await expect(reloaded.getByTestId("access-locked")).toContainText("Is this your computer?");

		const signedIn = await context.newPage();
		await signedIn.goto(host.url);
		await expect(reloaded.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 20_000 },
		);
		await expect(kept).toHaveCount(0, { timeout: 20_000 });
		await expect(search).toHaveValue("typed before the restart");

		await expect(idle.getByTestId("access-kept")).toHaveCount(0, { timeout: 20_000 });
		await expect(idle.getByTestId("search-palette")).toHaveCount(0);
		await idle.keyboard.press("ControlOrMeta+k");
		await expect(idle.getByTestId("search-palette")).toBeVisible();
	} finally {
		await context.close();
		await host.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});
