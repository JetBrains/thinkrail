import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, expect, type Page, test } from "@playwright/test";
import {
	ACCESS_REQUEST_HEADER,
	type ChatCreateResult,
	PROTOCOL_VERSION,
	type SessionStateRecord,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { E2E_BASE_CONFIG } from "./fixtures/analyticsConsent";
import { openChatMenu } from "./fixtures/app";
import { resolveBunExecutable } from "./fixtures/executables";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const SHOTS = join(E2E_SCREENSHOT_DIR, "gateway");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STATIC_DIR = join(ROOT, "apps", "web", "dist");
const SECRET_KEY = "sk-ant-e2e-never-shown";

interface RunningGateway {
	readonly origin: string;
	readonly claimUrl: string | null;
	readonly firstHostPort: number;
	readonly child: ChildProcess;
	readonly dir: string;
}

/** A gateway whose people's hosts are stand-in pages (`pages`) or real ThinkRail hosts (`hosts`); a `stopped` one starts again on its data and ports. */
async function startGateway(
	mode: "pages" | "hosts" = "pages",
	stopped?: RunningGateway,
): Promise<RunningGateway> {
	const dir = stopped?.dir ?? mkdtempSync(join(tmpdir(), "thinkrail-e2e-gateway-"));
	const samePorts = stopped ? [new URL(stopped.origin).port, String(stopped.firstHostPort)] : [];
	const child = spawn(
		resolveBunExecutable(),
		[join(ROOT, "e2e", "fixtures", "gatewayServer.ts"), dir, STATIC_DIR, mode, ...samePorts],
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
	const printed = JSON.parse(line) as Pick<RunningGateway, "origin" | "claimUrl" | "firstHostPort">;
	return { ...printed, child, dir };
}

async function anonymousPage(browser: Browser): Promise<Page> {
	const context = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	return context.newPage();
}

/** Claims a fresh gateway as `name`; the page lands on the admin surface. */
async function claim(browser: Browser, gateway: RunningGateway, name: string): Promise<Page> {
	const admin = await anonymousPage(browser);
	if (!gateway.claimUrl) throw new Error("a fresh gateway prints a claim link");
	await admin.goto(gateway.claimUrl);
	await expect(admin.getByTestId("access-claim")).toBeVisible();
	await admin.getByTestId("access-person-name").fill(name);
	await admin.getByTestId("access-submit").click();
	await expect(admin.getByTestId("gateway-admin")).toBeVisible();
	return admin;
}

/** The admin invites `name`, who joins in a browser of their own once the admin approves their code. */
async function invite(browser: Browser, admin: Page, name: string): Promise<Page> {
	await admin.getByTestId("gateway-invite-create").click();
	const link = await admin.getByTestId("gateway-invite-link").inputValue();
	expect(link).toContain("/gateway/join#k=");
	const joiner = await anonymousPage(browser);
	await joiner.goto(link);
	await expect(joiner.getByTestId("access-join")).toBeVisible();
	await joiner.getByTestId("access-person-name").fill(name);
	await joiner.getByTestId("access-submit").click();
	const code = (await joiner.getByTestId("access-join-code").textContent())?.trim() ?? "";
	expect(code).toMatch(/^\d{6}$/);
	await expect(admin.getByTestId("gateway-invite-link")).toHaveCount(0, { timeout: 15_000 });
	const pending = admin.getByTestId("gateway-join").filter({ hasText: name });
	await expect(pending.getByTestId("gateway-join-code")).toHaveText(code, { timeout: 15_000 });
	await pending.getByTestId("gateway-join-approve").click();
	return joiner;
}

/** The admin adds a device for `name`: a browser that opens the link is that person and asks for no name. */
async function addDevice(browser: Browser, admin: Page, name: string): Promise<Page> {
	const row = admin.getByTestId("gateway-person").filter({ hasText: name });
	await row.getByTestId("gateway-device-add").click();
	const link = await row.getByTestId("gateway-invite-link").inputValue();
	const device = await anonymousPage(browser);
	await device.goto(link);
	await device.getByTestId("access-device-name").fill("Second browser");
	await device.getByTestId("access-submit").click();
	const code = (await device.getByTestId("access-join-code").textContent())?.trim() ?? "";
	const pending = admin
		.getByTestId("gateway-join")
		.filter({ hasText: "New device: Second browser" });
	await expect(pending).toContainText(name, { timeout: 15_000 });
	await expect(pending.getByTestId("gateway-join-code")).toHaveText(code);
	await pending.getByTestId("gateway-join-approve").click();
	return device;
}

/** Waits for the gateway and the hosts it started to exit. */
async function endProcess({ child }: RunningGateway): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	child.kill("SIGTERM");
	await exited;
}

/** Ends its processes first, so nothing still writes when the folder goes. */
async function stopGateway(running: RunningGateway | undefined): Promise<void> {
	if (!running) return;
	await endProcess(running);
	rmSync(running.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

let gateway: RunningGateway;

test.beforeAll(async ({ browserName }) => {
	test.skip(browserName !== "chromium", "the gateway page is covered on Chromium");
	gateway = await startGateway();
});

test.afterAll(() => stopGateway(gateway));

test("the claimer administers the gateway: approves a joiner by code, who lands on their host's own origin; shares a write-only key; removes the person", async ({
	browser,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	const admin = await claim(browser, gateway, "Ada");
	const ada = admin.getByTestId("gateway-person").filter({ hasText: "Ada" });
	await expect(ada).toContainText("Admin");

	const adminSwitch = admin.getByRole("switch", { name: "Invite as an admin" });
	await adminSwitch.click();
	await admin.getByTestId("gateway-invite-create").click();
	await expect(admin.getByTestId("gateway-invite-admin-dialog")).toBeVisible();
	await admin.screenshot({ path: join(SHOTS, "admin-invite-dialog.png") });
	await admin.getByRole("button", { name: "Cancel" }).click();
	await expect(admin.getByTestId("gateway-invite-link")).toHaveCount(0);
	await admin.getByTestId("gateway-invite-create").click();
	await admin.getByTestId("gateway-invite-admin-confirm").click();
	const adminLink = await admin.getByTestId("gateway-invite-link").inputValue();
	await expect(adminSwitch).not.toBeChecked();
	const eli = await anonymousPage(browser);
	await eli.goto(adminLink);
	await eli.getByTestId("access-person-name").fill("Eli");
	await eli.getByTestId("access-submit").click();
	const waiting = admin.getByTestId("gateway-join").filter({ hasText: "Eli" });
	await expect(waiting).toContainText("Will be an admin", { timeout: 15_000 });
	await waiting.getByTestId("gateway-join-approve").click();
	await expect(admin.getByTestId("gateway-approve-admin-dialog")).toContainText(
		"Make Eli an admin?",
	);
	await admin.screenshot({ path: join(SHOTS, "admin-approve-dialog.png") });
	await admin.getByTestId("gateway-approve-admin-confirm").click();
	await expect(waiting).toHaveCount(0);
	await eli.context().close();
	await admin.reload();
	await expect(admin.getByTestId("gateway-admin")).toBeVisible();
	await expect(admin.getByTestId("gateway-invite-link")).toHaveCount(0);

	const joiner = await invite(browser, admin, "Dana");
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

	const spawner = admin.getByTestId("gateway-spawner");
	await expect(spawner.getByTestId("gateway-spawner-current")).toContainText("Linux user");
	await spawner.getByTestId("gateway-spawner-kind-container").click();
	await spawner.getByTestId("gateway-spawner-image").fill("ghcr.io/jetbrains/thinkrail-host:1.2.3");
	await spawner.getByTestId("gateway-spawner-save").click();
	const switching = admin.getByTestId("gateway-spawner-switch-dialog");
	await expect(switching).toContainText("Chats and files do not move");
	await expect(switching).toContainText("Switching back brings the old chats and files back");
	await switching.getByRole("button", { name: "Cancel" }).click();
	await expect(spawner.getByTestId("gateway-spawner-current")).toContainText("Linux user");
	await spawner.getByTestId("gateway-spawner-save").click();
	await admin.getByTestId("gateway-spawner-switch-confirm").click();
	await expect(spawner.getByTestId("gateway-spawner-current")).toContainText("Docker container");
	const danaRow = admin.getByTestId("gateway-person").filter({ hasText: "Dana" });
	await expect(danaRow).toContainText("Restart to use the new spawner");
	await danaRow.getByRole("button", { name: "Restart" }).click();
	await expect(danaRow).toContainText("Host running");
	await expect(danaRow).not.toContainText("Restart to use the new spawner");
	await admin.screenshot({ path: join(SHOTS, "admin.png"), fullPage: true });

	const second = await addDevice(browser, admin, "Dana");
	await expect(second.getByTestId("e2e-person-host")).toHaveText(
		"Dana's host, opened by its owner",
		{ timeout: 15_000 },
	);
	expect(new URL(second.url()).origin).toBe(hostOrigin);
	await expect(admin.getByTestId("gateway-person")).toHaveCount(3);
	await admin.screenshot({ path: join(SHOTS, "devices.png"), fullPage: true });
	await danaRow
		.getByTestId("gateway-device")
		.filter({ hasText: "Second browser" })
		.getByTestId("gateway-device-revoke")
		.click();
	await admin.getByTestId("gateway-revoke-confirm").click();
	await expect(danaRow.getByTestId("gateway-device")).toHaveCount(1);
	await second.reload();
	await expect(second.getByTestId("access-locked")).toBeVisible();
	await joiner.reload();
	await expect(joiner.getByTestId("e2e-person-host")).toBeVisible();

	await admin
		.getByTestId("gateway-person")
		.filter({ hasText: "Dana" })
		.getByTestId("gateway-person-remove")
		.click();
	await admin.getByTestId("gateway-remove-confirm").click();
	await expect(admin.getByTestId("gateway-person")).toHaveCount(2);
	await joiner.reload();
	await expect(joiner.getByTestId("access-locked")).toBeVisible();
});

/** Someone opens the invite link just created and asks to join as `name`; they wait for the admin. */
async function askToJoin(browser: Browser, admin: Page, name: string): Promise<void> {
	const page = await anonymousPage(browser);
	await page.goto(await admin.getByTestId("gateway-invite-link").inputValue());
	await page.getByTestId("access-person-name").fill(name);
	await page.getByTestId("access-submit").click();
	await expect(page.getByTestId("access-join-code")).toBeVisible();
	await expect(admin.getByTestId("gateway-join").filter({ hasText: name })).toBeVisible({
		timeout: 15_000,
	});
}

test("the admin page keeps up: copied links, a finished approval, a moved provider and a changed container image", async ({
	browser,
}) => {
	test.setTimeout(120_000);
	mkdirSync(SHOTS, { recursive: true });
	const own = await startGateway();
	try {
		const admin = await claim(browser, own, "Ada");
		await admin.context().grantPermissions(["clipboard-read", "clipboard-write"]);
		const ada = admin.getByTestId("gateway-person").filter({ hasText: "Ada" });

		await ada.getByTestId("gateway-device-add").click();
		const deviceLink = ada.getByTestId("gateway-invite-link");
		const first = await deviceLink.inputValue();
		await ada.getByRole("button", { name: "Copy" }).click();
		await expect(ada.getByRole("button", { name: "Copied" })).toBeVisible();
		await ada.getByTestId("gateway-device-add").click();
		await expect(deviceLink).not.toHaveValue(first);
		await ada.screenshot({ path: join(SHOTS, "copy-link.png") });
		await expect(ada.getByRole("button", { name: "Copy", exact: true })).toBeVisible();

		await admin.getByRole("switch", { name: "Invite as an admin" }).click();
		await admin.getByTestId("gateway-invite-create").click();
		await admin.getByTestId("gateway-invite-admin-confirm").click();
		await askToJoin(browser, admin, "Eli");
		await admin.getByTestId("gateway-join-approve").click();
		const approval = admin.getByTestId("gateway-approve-admin-dialog");
		await expect(approval).toContainText("Make Eli an admin?");
		await admin.evaluate(async (header) => {
			const state = await (await fetch("/gateway/api/state")).json();
			await fetch("/gateway/api/deny", {
				method: "POST",
				headers: { "Content-Type": "application/json", [header.name]: header.value },
				body: JSON.stringify({ joinId: state.access.pending[0].id }),
			});
		}, ACCESS_REQUEST_HEADER);
		await expect(admin.getByTestId("gateway-join")).toHaveCount(0, { timeout: 15_000 });
		await expect(approval).toHaveCount(0);
		await admin.getByTestId("gateway-invite-create").click();
		await askToJoin(browser, admin, "Dana");
		await admin.screenshot({ path: join(SHOTS, "approval.png") });
		await expect(approval).toHaveCount(0);

		await admin.getByTestId("gateway-provider-add").click();
		await admin.getByTestId("gateway-provider-name").fill("Team");
		await admin.getByTestId("gateway-provider-key").fill(SECRET_KEY);
		await admin.getByTestId("gateway-provider-models").fill("claude-x");
		await admin.getByTestId("gateway-provider-save").click();
		await admin.getByTestId("gateway-provider").getByRole("button", { name: "Edit" }).click();
		const form = admin.getByTestId("gateway-provider-form");
		const save = form.getByTestId("gateway-provider-save");
		await expect(save).toBeEnabled();
		await form.getByTestId("gateway-provider-kind-openai-compatible").click();
		await expect(save).toBeDisabled();
		await form.screenshot({ path: join(SHOTS, "moved-provider.png"), animations: "disabled" });
		await form.getByTestId("gateway-provider-key").fill("sk-new");
		await expect(save).toBeEnabled();
		await form.getByRole("button", { name: "Cancel" }).click();

		const spawner = admin.getByTestId("gateway-spawner");
		await spawner.getByTestId("gateway-spawner-kind-container").click();
		await spawner.getByTestId("gateway-spawner-image").fill("thinkrail-host:1.2.3");
		await spawner.getByTestId("gateway-spawner-save").click();
		await admin
			.getByTestId("gateway-spawner-switch-dialog")
			.screenshot({ path: join(SHOTS, "switch-dialog.png") });
		await admin.getByTestId("gateway-spawner-switch-confirm").click();
		await expect(spawner.getByTestId("gateway-spawner-current")).toContainText("1.2.3");
		await ada.getByTestId("gateway-host-start").click();
		await expect(ada).toContainText("Host running");
		await spawner.getByTestId("gateway-spawner-image").fill("thinkrail-host:1.2.4");
		await spawner.getByTestId("gateway-spawner-save").click();
		await expect(spawner.getByTestId("gateway-spawner-current")).toContainText("1.2.4");
		await expect(ada).toContainText("Restart to use the new spawner");
		await ada.screenshot({ path: join(SHOTS, "restart-hint.png") });
		await ada.getByRole("button", { name: "Restart" }).click();
		await expect(ada).not.toContainText("Restart to use the new spawner");
	} finally {
		await stopGateway(own);
	}
});

/** Asks the host over a socket the page opens itself, so it acts with the page's own credentials. */
function pageRequest<T>(page: Page, method: string, params: unknown): Promise<T | null> {
	return page.evaluate(
		async ({ method, params, protocol }) => {
			const scheme = location.protocol === "https:" ? "wss:" : "ws:";
			const id = crypto.randomUUID();
			const socket = new WebSocket(
				`${scheme}//${location.host}/ws?client=gateway-probe-${id}&protocol=${protocol}`,
			);
			return new Promise<T | null>((resolve, reject) => {
				socket.addEventListener("open", () => socket.send(JSON.stringify({ id, method, params })));
				socket.addEventListener("message", (event) => {
					const frame = JSON.parse(String(event.data)) as { id?: string; ok?: boolean; result?: T };
					if (frame.id !== id) return;
					socket.close();
					resolve(frame.ok ? (frame.result ?? null) : null);
				});
				socket.addEventListener("error", () => reject(new Error("probe socket failed")));
			});
		},
		{ method, params, protocol: PROTOCOL_VERSION },
	);
}

const SHARED = "Release plan";
const PRIVATE = "Ada's private notes";

/** A projectless chat on Ada's host with one persisted exchange, seeded into her host's own agent dir. */
async function seedChat(
	team: RunningGateway,
	page: Page,
	title: string,
	text: string,
): Promise<ChatCreateResult> {
	const chat = await pageRequest<ChatCreateResult>(page, "chat.create", {});
	if (!chat) throw new Error("chat.create failed on the person's host");
	await pageRequest(page, "session.dispose", { sessionId: chat.sessionId });
	const { worktreePath } = chat.workspace;
	const people = realpathSync(join(team.dir, "people"));
	const person = relative(people, worktreePath).split(sep)[0] ?? "";
	if (!person || person === "..")
		throw new Error("the chat is not under the gateway's people folder");
	const home = join(people, person);
	seedWorkspaceSession(
		worktreePath,
		{
			id: chat.sessionId,
			name: title,
			messages: [
				{ role: "user", text: `Start ${title}.`, timestamp: 1_706_000_000_001 },
				{ role: "assistant", text, timestamp: 1_706_000_000_002 },
			],
		},
		join(home, "agent"),
	);
	return chat;
}

/** A page in the workspace opens with its own sheet, which the browser asks for without a cookie; the token reads that folder alone. */
async function expectPreview(
	page: Page,
	{ id, worktreePath }: ChatCreateResult["workspace"],
): Promise<void> {
	mkdirSync(join(worktreePath, "site"));
	writeFileSync(
		join(worktreePath, "site", "index.html"),
		'<!doctype html><link rel="stylesheet" href="style.css"><p id="styled">Preview</p>',
	);
	writeFileSync(join(worktreePath, "site", "style.css"), "#styled { color: rgb(255, 0, 0); }");
	writeFileSync(join(worktreePath, "notes.md"), "Not previewed.");
	const minted = await pageRequest<{ token: string }>(page, "access.viewToken", {
		workspaceId: id,
		path: "site/index.html",
	});
	const view = `${new URL(page.url()).origin}/view/~${minted?.token}/${id}`;
	const preview = await page.context().newPage();
	await preview.goto(`${view}/site/index.html`);
	await expect(preview.locator("#styled")).toHaveCSS("color", "rgb(255, 0, 0)");
	await preview.close();
	expect((await fetch(`${view}/site/style.css`)).status).toBe(200);
	for (const path of ["notes.md", "site/..%2Fnotes.md"]) {
		expect((await fetch(`${view}/${path}`)).status).toBe(403);
	}
}

test.describe("sharing across the gateway", () => {
	let team: RunningGateway;

	test.beforeAll(async ({ browserName }) => {
		test.skip(browserName !== "chromium", "the gateway page is covered on Chromium");
		team = await startGateway("hosts");
	});

	test.afterAll(() => stopGateway(team));

	test("a gateway person opens another's Share link, joins as themself by code, sees only that chat, and revoking cuts them off", async ({
		browser,
	}) => {
		test.setTimeout(120_000);
		mkdirSync(SHOTS, { recursive: true });
		const admin = await claim(browser, team, "Ada");
		const dana = await invite(browser, admin, "Dana");
		await expect(dana.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 30_000 },
		);
		const danaOrigin = new URL(dana.url()).origin;

		const ada = await admin.context().newPage();
		await ada.goto(`${team.origin}/gateway/`);
		await ada.getByTestId("gateway-open-workspace").click();
		await expect(ada.getByTestId("connection-status")).toHaveAttribute("data-status", "connected", {
			timeout: 30_000,
		});
		const adaOrigin = new URL(ada.url()).origin;
		expect([team.origin, danaOrigin]).not.toContain(adaOrigin);
		const shared = await seedChat(team, ada, SHARED, "Ship on Thursday after the smoke run.");
		await seedChat(team, ada, PRIVATE, "Only Ada reads this.");
		await expectPreview(ada, shared.workspace);
		await pageRequest(ada, "settings.update", { config: E2E_BASE_CONFIG });
		await ada.reload();
		await ada.getByTestId("chat-item").filter({ hasText: SHARED }).click();
		await expect(ada.getByText("Ship on Thursday after the smoke run.")).toBeVisible();

		await (await openChatMenu(ada)).getByTestId("share-chat").click();
		const dialog = ada.getByTestId("share-dialog");
		await dialog.getByTestId("share-name").fill("Dana");
		await dialog.getByTestId("share-create").click();
		const link = await dialog.getByTestId("invite-link").inputValue();
		expect(new URL(link).origin).toBe(adaOrigin);

		await dana.goto(link);
		const joinPage = dana.getByTestId("access-join");
		await expect(joinPage).toBeVisible({ timeout: 15_000 });
		expect(new URL(dana.url()).origin).toBe(adaOrigin);
		await expect(joinPage.getByTestId("access-device-name")).toHaveCount(0);
		await expect(joinPage.getByTestId("access-person-name")).toHaveValue("Dana");
		await joinPage.getByTestId("access-submit").click();
		const code = (await dana.getByTestId("access-join-code").textContent())?.trim() ?? "";
		expect(code).toMatch(/^\d{6}$/);
		const pending = dialog.getByTestId("share-pending");
		await expect(pending).toHaveAttribute("data-code", code, { timeout: 15_000 });
		await pending.getByTestId("share-approve").click();

		await expect(dana.getByText("Ship on Thursday after the smoke run.")).toBeVisible({
			timeout: 15_000,
		});
		expect(new URL(dana.url()).origin).toBe(adaOrigin);
		await expect(dana.getByTestId("chat-item")).toHaveCount(1);
		await expect(dana.getByTestId("chat-item")).toContainText(SHARED);
		const states = await pageRequest<SessionStateRecord[]>(dana, "session.stateList", {});
		expect(states?.map((record) => record.sessionId)).toEqual([shared.sessionId]);
		await dana.screenshot({ path: join(SHOTS, "guest-across-gateway.png") });

		await dialog
			.getByTestId("share-person")
			.filter({ hasText: "Dana" })
			.getByTestId("share-revoke")
			.click();
		await expect(dialog.getByTestId("share-person").filter({ hasText: "Dana" })).toHaveCount(0);
		await expect(dana.getByTestId("gateway-not-shared")).toBeVisible({ timeout: 20_000 });
		await dana.getByTestId("gateway-open-own").click();
		await expect(dana.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 30_000 },
		);
		expect(new URL(dana.url()).origin).toBe(danaOrigin);
	});
});

test("a workspace the admin stopped stays stopped while its pages are open, until the admin starts it", async ({
	browser,
}) => {
	test.setTimeout(120_000);
	mkdirSync(SHOTS, { recursive: true });
	const team = await startGateway("hosts");
	try {
		const admin = await claim(browser, team, "Ada");
		const dana = await invite(browser, admin, "Dana");
		const status = dana.getByTestId("connection-status");
		await expect(status).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		const second = await dana.context().newPage();
		await second.goto(dana.url());
		await expect(second.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 30_000 },
		);

		const row = admin.getByTestId("gateway-person").filter({ hasText: "Dana" });
		const refused = dana.waitForResponse((answer) => answer.status() === 503);
		await row.getByRole("button", { name: "Stop" }).click();
		await refused;
		await second.reload();
		const stopped = second.getByTestId("gateway-host-stopped");
		await expect(stopped).toContainText("An admin stopped this workspace");
		await second.screenshot({ path: join(SHOTS, "stopped-person.png") });
		await stopped.getByTestId("gateway-open-again").click();
		await expect(stopped).toBeVisible();
		await admin.reload();
		await expect(row.getByTestId("gateway-host-status")).toHaveText(
			"Host stopped until an admin starts it",
		);
		await expect(status).not.toHaveAttribute("data-status", "connected");
		await row.screenshot({ path: join(SHOTS, "stopped-admin.png") });

		await row.getByTestId("gateway-host-start").click();
		await expect(row).toContainText("Host running", { timeout: 30_000 });
		await expect(status).toHaveAttribute("data-status", "connected", { timeout: 60_000 });
		await stopped.getByTestId("gateway-open-again").click();
		await expect(second.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 30_000 },
		);
	} finally {
		await stopGateway(team);
	}
});

test("after a gateway restart a member's open page signs in again by itself, with the text not sent yet", async ({
	browser,
}) => {
	test.setTimeout(120_000);
	mkdirSync(SHOTS, { recursive: true });
	let team = await startGateway("hosts");
	let startTurn = () => {};
	try {
		const admin = await claim(browser, team, "Ada");
		const dana = await invite(browser, admin, "Dana");
		const status = dana.getByTestId("connection-status");
		await expect(status).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await pageRequest(dana, "settings.update", { config: E2E_BASE_CONFIG });
		const chat = await seedChat(team, dana, "Launch notes", "The launch is on Friday.");
		let interrupted = false;
		await dana.routeWebSocket(/\/ws(\?|$)/, (page) => {
			const server = page.connectToServer();
			page.onMessage((message) => {
				if (message.toString().includes('"method":"session.abort"')) interrupted = true;
				else server.send(message);
			});
			server.onMessage((message) => page.send(message));
			startTurn = () =>
				page.send(
					JSON.stringify({
						channel: WS_CHANNELS.piEvent,
						data: { sessionId: chat.sessionId, event: { type: "agent_start" } },
					}),
				);
		});
		await dana.reload();
		await dana.getByTestId("chat-item").filter({ hasText: "Launch notes" }).click();
		await expect(dana.getByText("The launch is on Friday.")).toBeVisible();
		const field = dana.getByTestId("chat-input");
		startTurn();
		await expect(dana.getByTestId("chat-abort")).toBeVisible();
		await field.fill("Do this instead");
		await field.press("ControlOrMeta+Shift+Enter");
		await expect.poll(() => interrupted).toBe(true);
		await field.fill("Half a thought");
		let loads = 0;
		dana.on("load", () => {
			loads += 1;
		});

		await endProcess(team);
		await expect(status).toHaveAttribute("data-status", "disconnected");
		await dana.waitForTimeout(3_000);
		expect(loads).toBe(0);
		await expect(field).toHaveValue("Half a thought");
		team = await startGateway("hosts", team);

		await expect.poll(() => loads, { timeout: 30_000 }).toBeGreaterThan(0);
		await expect(status).toHaveAttribute("data-status", "connected", { timeout: 30_000 });
		await expect(dana.getByTestId("access-kept")).toHaveCount(0);
		await expect(field).toHaveValue("Do this instead\n\nHalf a thought", { timeout: 15_000 });
		expect(dana.url()).toContain(chat.sessionId);
		await dana.screenshot({ path: join(SHOTS, "after-gateway-restart.png") });
	} finally {
		await stopGateway(team);
	}
});
