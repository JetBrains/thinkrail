import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { openAppFresh, openSettingsSection } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { E2eWire } from "./fixtures/wire";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = join(E2E_SCREENSHOT_DIR, "relay");
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

interface RelayProcess {
	readonly url: string;
	readonly token: string;
	stop(): void;
}

/** A relay without TLS on loopback (`packages/server/src/devRelay.ts`), in a data dir of its own. */
async function startRelay(): Promise<RelayProcess> {
	const dataDir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-relay-"));
	const child: ChildProcess = spawn(resolveBunExecutable(), ["packages/server/src/devRelay.ts"], {
		cwd: rootDir,
		stdio: ["ignore", "pipe", "inherit"],
		env: { ...process.env, THINKRAIL_DATA_DIR: dataDir, THINKRAIL_NO_ANALYTICS: "1" },
	});
	const stop = () => {
		child.kill("SIGTERM");
		rmSync(dataDir, { recursive: true, force: true });
	};
	const printed = await new Promise<{ url: string; token: string }>((resolve, reject) => {
		let text = "";
		const timer = setTimeout(() => reject(new Error(`the relay printed no URL: ${text}`)), 30_000);
		child.stdout?.on("data", (chunk: Buffer) => {
			text += chunk.toString();
			const line = text.split("\n").find((candidate) => candidate.startsWith("{"));
			if (!line) return;
			clearTimeout(timer);
			resolve(JSON.parse(line) as { url: string; token: string });
		});
		child.on("exit", (code) => reject(new Error(`the relay exited (${code}): ${text}`)));
	}).catch((error: unknown) => {
		stop();
		throw error;
	});
	return { ...printed, stop };
}

async function unlinkRelay(): Promise<void> {
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("relay.spec needs the project's host baseURL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("access.relayUnlink", {});
	} finally {
		wire.close();
	}
}

test("the owner makes the host reachable through a relay, where a browser without a session gets the Locked page, then unpairs it", async ({
	browser,
	page,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	const relay = await startRelay();
	try {
		await openAppFresh(page);
		const settings = await openSettingsSection(page, "people");
		const group = settings.getByTestId("access-relay-group");
		await expect(group.getByTestId("access-relay-connect")).toBeDisabled();
		await group.getByTestId("access-relay-url").fill(relay.url);
		await group.getByTestId("access-relay-token").fill(relay.token);
		await group.getByTestId("access-relay-connect").click();
		const status = group.getByTestId("access-relay-status").locator("[data-status]");
		await expect(status).toHaveAttribute("data-status", "connected", { timeout: 15_000 });
		const browserUrl = /http:\/\/127\.0\.0\.1:\d+/.exec((await status.textContent()) ?? "")?.[0];
		if (!browserUrl) throw new Error("the relay status names no browser URL");
		await group.scrollIntoViewIfNeeded();
		await shot(page, "remote-access-connected");

		const visitorContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
		try {
			const visitor = await visitorContext.newPage();
			await visitor.goto(`${browserUrl}/`);
			await expect(visitor.getByTestId("access-locked")).toBeVisible({ timeout: 15_000 });
			await shot(visitor, "locked-through-relay");
		} finally {
			await visitorContext.close();
		}

		await group.getByTestId("access-relay-unpair").click();
		await expect(group.getByTestId("access-relay-status")).toHaveCount(0);
		await expect(group.getByTestId("access-relay-unpair")).toBeDisabled();
		const forgotten = await fetch(`${browserUrl}/`).then(
			() => "answered",
			() => "refused",
		);
		expect(forgotten).toBe("refused");
		await group.getByTestId("access-relay-url").fill(relay.url);
		await group.getByTestId("access-relay-connect").click();
		await expect(status).toHaveAttribute("data-status", "refused", { timeout: 15_000 });

		await group.getByTestId("access-relay-unlink").click();
		await expect(group.getByTestId("access-relay-status")).toHaveCount(0);
		await expect(group.getByTestId("access-relay-url")).toHaveValue("");
		await expect(group.getByTestId("access-relay-unlink")).toBeDisabled();
	} finally {
		await unlinkRelay();
		relay.stop();
	}
});
