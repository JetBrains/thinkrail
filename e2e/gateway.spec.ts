import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { resolveBunExecutable } from "./fixtures/executables";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_SCREENSHOT_DIR } from "./fixtures/paths";

const SHOTS = join(E2E_SCREENSHOT_DIR, "gateway");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STATIC_DIR = join(ROOT, "apps", "web", "dist");
const SECRET_KEY = "sk-ant-e2e-never-shown";

interface RunningGateway {
	readonly origin: string;
	readonly claimUrl: string;
	readonly child: ChildProcess;
	readonly dir: string;
}

async function startGateway(): Promise<RunningGateway> {
	const dir = mkdtempSync(join(tmpdir(), "thinkrail-e2e-gateway-"));
	const child = spawn(
		resolveBunExecutable(),
		[join(ROOT, "e2e", "fixtures", "gatewayServer.ts"), dir, STATIC_DIR],
		{ cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] },
	);
	const line = await new Promise<string>((resolve, reject) => {
		let buffered = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			buffered += chunk.toString();
			const json = buffered.split("\n").find((candidate) => candidate.startsWith("{"));
			if (json) resolve(json);
		});
		child.on("exit", (code) => reject(new Error(`the gateway exited (${code})`)));
	});
	const { origin, claimUrl } = JSON.parse(line) as { origin: string; claimUrl: string | null };
	if (!claimUrl) throw new Error("a fresh gateway prints a claim link");
	return { origin, claimUrl, child, dir };
}

async function anonymousPage(browser: Browser): Promise<Page> {
	const context = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	return context.newPage();
}

let gateway: RunningGateway;

test.beforeAll(async ({ browserName }) => {
	test.skip(browserName !== "chromium", "the gateway page is covered on Chromium");
	gateway = await startGateway();
});

test.afterAll(() => {
	gateway?.child.kill("SIGTERM");
	if (gateway) rmSync(gateway.dir, { recursive: true, force: true });
});

test("the claimer administers the gateway: approves a joiner by code, who lands on their host's own origin; shares a write-only key; removes the person", async ({
	browser,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	const admin = await anonymousPage(browser);
	await admin.goto(gateway.claimUrl);
	await expect(admin.getByTestId("access-claim")).toBeVisible();
	await admin.getByTestId("access-person-name").fill("Ada");
	await admin.getByTestId("access-submit").click();
	await expect(admin.getByTestId("gateway-admin")).toBeVisible();
	const ada = admin.getByTestId("gateway-person").filter({ hasText: "Ada" });
	await expect(ada).toContainText("Admin");

	await admin.getByTestId("gateway-invite-create").click();
	const link = await admin.getByTestId("gateway-invite-link").inputValue();
	expect(link).toContain("/gateway/join#k=");

	const joiner = await anonymousPage(browser);
	await joiner.goto(link);
	await expect(joiner.getByTestId("access-join")).toBeVisible();
	await joiner.getByTestId("access-person-name").fill("Dana");
	await joiner.getByTestId("access-submit").click();
	const code = (await joiner.getByTestId("access-join-code").textContent())?.trim() ?? "";
	expect(code).toMatch(/^\d{6}$/);

	const pending = admin.getByTestId("gateway-join").filter({ hasText: "Dana" });
	await expect(pending.getByTestId("gateway-join-code")).toHaveText(code, { timeout: 15_000 });
	await pending.getByTestId("gateway-join-approve").click();
	await expect(joiner.getByTestId("e2e-person-host")).toHaveText(
		"Dana's host, opened by its owner",
		{
			timeout: 15_000,
		},
	);
	const hostOrigin = new URL(joiner.url()).origin;
	expect(hostOrigin).not.toBe(gateway.origin);
	const cookies = await joiner.context().cookies(hostOrigin);
	expect(cookies.find((cookie) => cookie.name.startsWith("tr_gateway_host_"))).toMatchObject({
		name: `tr_gateway_host_${new URL(hostOrigin).port}`,
		httpOnly: true,
		sameSite: "Strict",
	});
	const fromHost = await joiner.evaluate(
		async (url) => (await fetch(url, { credentials: "include" }).catch(() => null))?.status ?? 0,
		`${gateway.origin}/gateway/api/state`,
	);
	expect(fromHost).not.toBe(200);
	await joiner.goto(`${gateway.origin}/gateway/`);
	await expect(joiner.getByTestId("e2e-person-host")).toBeVisible({ timeout: 15_000 });
	expect(new URL(joiner.url()).origin).toBe(hostOrigin);

	const adminHost = await admin.context().newPage();
	await adminHost.goto(`${gateway.origin}/gateway/`);
	await adminHost.getByTestId("gateway-open-workspace").click();
	await expect(adminHost.getByTestId("e2e-person-host")).toHaveText(
		"Ada's host, opened by its owner",
		{ timeout: 15_000 },
	);
	const adminOrigin = new URL(adminHost.url()).origin;
	expect([gateway.origin, hostOrigin]).not.toContain(adminOrigin);
	await adminHost.close();
	await expect(admin.getByTestId("gateway-person").filter({ hasText: "Dana" })).toContainText(
		"Host running",
		{ timeout: 15_000 },
	);

	await admin.getByTestId("gateway-provider-add").click();
	await admin.getByTestId("gateway-provider-name").fill("Team Anthropic");
	await admin.getByTestId("gateway-provider-key").fill(SECRET_KEY);
	await admin.getByTestId("gateway-provider-save").click();
	const provider = admin.getByTestId("gateway-provider").filter({ hasText: "Team Anthropic" });
	await expect(provider).toContainText("Key saved");
	await expect(admin.getByTestId("gateway-provider-key")).toHaveCount(0);
	expect(await admin.content()).not.toContain(SECRET_KEY);
	await provider.getByRole("button", { name: "Edit" }).click();
	await expect(admin.getByTestId("gateway-provider-key")).toHaveValue("");
	await admin.getByRole("button", { name: "Cancel" }).click();
	await admin.screenshot({ path: join(SHOTS, "admin.png"), fullPage: true });

	await admin
		.getByTestId("gateway-person")
		.filter({ hasText: "Dana" })
		.getByTestId("gateway-person-remove")
		.click();
	await admin.getByTestId("gateway-remove-confirm").click();
	await expect(admin.getByTestId("gateway-person")).toHaveCount(1);
	await joiner.reload();
	await expect(joiner.getByTestId("access-locked")).toBeVisible();
});
