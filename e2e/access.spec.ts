import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type AccessState, type AccessWhoami, PROTOCOL_VERSION } from "@thinkrail/contracts";
import {
	closeSettings,
	defaultWorkspaceRow,
	openAppFresh,
	openFixtureProject,
	openSettingsSection,
	PHONE_VIEWPORT,
} from "./fixtures/app";
import { joinAsGuest } from "./fixtures/guests";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { fakeTailscaleServe } from "./fixtures/tailscaleServe";
import { E2eWire } from "./fixtures/wire";

const SHOTS = join(E2E_SCREENSHOT_DIR, "access");
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

/** Turns Tailscale mode off and removes everyone but the owner person, every invite and join, for a clean repeat. */
async function forgetPeople(): Promise<void> {
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("access.spec needs the project's host baseURL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		await wire.request("access.setTailscale", {
			enabled: false,
			newPeople: "ask",
			serve: false,
			ownerLogins: [],
		});
		const state: AccessState = await wire.request("access.state", {});
		for (const join of state.pending) await wire.request("access.denyJoin", { joinId: join.id });
		for (const invite of state.invites) {
			await wire.request("access.cancelInvite", { inviteId: invite.id });
		}
		for (const person of state.people) {
			if (!person.owner) await wire.request("access.removePerson", { personId: person.id });
		}
	} finally {
		wire.close();
	}
}

/** Asks the host over a socket this page opens itself, so it acts with the page's own cookies. */
function pageRequest(page: Page, method: string): Promise<{ ok: boolean; errorCode?: string }> {
	return page.evaluate(
		async ({ method, protocol }) => {
			const scheme = location.protocol === "https:" ? "wss:" : "ws:";
			const socket = new WebSocket(
				`${scheme}//${location.host}/ws?client=access-probe&protocol=${protocol}`,
			);
			return new Promise<{ ok: boolean; errorCode?: string }>((resolve, reject) => {
				socket.addEventListener("open", () =>
					socket.send(JSON.stringify({ id: "probe", method, params: {} })),
				);
				socket.addEventListener("message", (event) => {
					const frame = JSON.parse(String(event.data)) as {
						id?: string;
						ok?: boolean;
						errorCode?: string;
					};
					if (frame.id !== "probe") return;
					socket.close();
					resolve({
						ok: frame.ok === true,
						...(frame.errorCode ? { errorCode: frame.errorCode } : {}),
					});
				});
				socket.addEventListener("error", () => reject(new Error("probe socket failed")));
			});
		},
		{ method, protocol: PROTOCOL_VERSION },
	);
}

test.afterEach(forgetPeople);

test("the owner invites a prompter, approves her device by its code, and revoking it locks her out", async ({
	browser,
	context,
	page,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await openAppFresh(page);
	const settings = await openSettingsSection(page, "people");
	await expect(settings.getByTestId("access-person").first()).toHaveAttribute("data-name", "Owner");

	await settings.getByTestId("access-invite-person").click();
	const invite = page.getByTestId("invite-dialog");
	await invite.getByTestId("invite-name").fill("Olya");
	await invite.getByTestId("invite-role-prompter").check();
	await expect(invite.getByTestId("invite-approval")).toHaveAttribute("aria-checked", "true");
	await shot(page, "invite-dialog");
	await invite.getByTestId("invite-create").click();
	await expect(invite.getByTestId("invite-local-only")).toBeVisible();
	await expect(invite.getByTestId("invite-qr")).toHaveCount(0);
	await shot(page, "invite-link");
	await invite.getByTestId("invite-copy").click();
	const link = await page.evaluate(() => navigator.clipboard.readText());
	expect(link).toBe(await invite.getByTestId("invite-link").inputValue());
	expect(new URL(link).pathname).toBe("/join");
	expect(new URL(link).search).toBe("");
	await invite.getByTestId("invite-done").click();
	await expect(settings.getByTestId("access-invite")).toHaveCount(1);

	const olyaContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		const olya = await olyaContext.newPage();
		const appSockets: { closed: boolean }[] = [];
		olya.on("websocket", (socket) => {
			if (socket.url().includes("access-probe")) return;
			const entry = { closed: false };
			appSockets.push(entry);
			socket.on("close", () => {
				entry.closed = true;
			});
		});
		await olya.goto(link);
		const join = olya.getByTestId("access-join");
		await expect(join).toBeVisible();
		expect(new URL(olya.url()).hash).toBe("");
		await expect(join.getByTestId("access-person-name")).toHaveValue("Olya");
		await join.getByTestId("access-device-name").fill("Olya's laptop");
		await shot(olya, "join");
		await join.getByTestId("access-submit").click();
		const code = await olya.getByTestId("access-join-code").textContent();
		expect(code).toMatch(/^\d{6}$/);

		const pending = settings.getByTestId("access-pending");
		await expect(pending).toHaveAttribute("data-code", code ?? "");
		await expect(pending).toContainText("Olya's laptop");
		await shot(olya, "join-pending");
		await shot(page, "people-pending");
		await pending.getByTestId("access-approve").click();
		await expect(pending).toHaveCount(0);

		await expect(olya.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{
				timeout: 15_000,
			},
		);
		expect(new URL(olya.url()).pathname).toBe("/");
		expect(await pageRequest(olya, "access.state")).toEqual({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});
		await olya.getByTestId("open-settings").click();
		await expect(olya.getByTestId("settings-nav-appearance")).toBeVisible();
		await expect(olya.getByTestId("settings-nav-people")).toHaveCount(0);
		await closeSettings(olya);
		await olya.getByTestId("welcome-action").filter({ hasText: "Chat without a project" }).click();
		await expect(olya.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(1);

		expect(appSockets.length).toBeGreaterThan(0);
		const device = settings.getByTestId("access-device").filter({ hasText: "Olya's laptop" });
		await expect(device).toContainText("last seen");
		await shot(page, "people");
		await device.getByTestId("access-device-revoke").click();
		await page.getByTestId("access-confirm").click();
		await expect(device).toHaveCount(0);
		await expect.poll(() => appSockets.every((socket) => socket.closed)).toBe(true);
		await expect(olya.getByTestId("access-locked")).toBeVisible({ timeout: 15_000 });
		await olya.reload();
		await expect(olya.getByTestId("access-locked")).toBeVisible();
		await shot(olya, "locked");
	} finally {
		await olyaContext.close();
	}
});

test("an owner learns of a request for access from a toast and the Settings badge, on a phone too, and approving an owner asks first", async ({
	browser,
	page,
}) => {
	await openAppFresh(page);
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("access.spec needs the project's host baseURL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	const phoneContext = await browser.newContext({
		baseURL,
		viewport: PHONE_VIEWPORT,
		hasTouch: true,
		isMobile: true,
	});
	const samContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE, baseURL });
	try {
		const phone = await phoneContext.newPage();
		await phone.goto("/");
		await expect(phone.getByTestId("mobile-tab-settings")).toBeVisible();
		await expect(page.getByTestId("access-requests-badge")).toHaveCount(0);

		const invite = await wire.request("access.invite", { role: "owner", requireApproval: true });
		const { linkFingerprint } = await wire.request("access.state", {});
		const sam = await samContext.newPage();
		await sam.goto(`/join#${new URLSearchParams({ k: invite.token, fp: linkFingerprint })}`);
		await sam.getByTestId("access-person-name").fill("Sam");
		await sam.getByTestId("access-device-name").fill("Sam's laptop");
		await sam.getByTestId("access-submit").click();
		await expect(sam.getByTestId("access-join-code")).toBeVisible();

		for (const owner of [page, phone]) {
			await expect(owner.getByTestId("access-requests-badge")).toHaveText("1");
			const toast = owner.getByTestId("toast").filter({ hasText: "Sam asks for access" });
			await expect(toast).toHaveCount(1);
			if (owner === page) {
				await page.getByTestId("open-settings").click();
				await page.getByTestId("settings-search").fill("theme");
				await expect(page.getByTestId("settings-search-result").first()).toBeVisible();
			}
			await toast.getByTestId("toast-action").click();
			await shot(owner, `review-${owner === phone ? "phone" : "after-search"}`);
			await expect(owner.getByTestId("access-pending")).toContainText("Sam");
			if (owner === phone) await phone.getByTestId("settings-sheet-back").tap();
			await expect(owner.getByTestId("settings-people-badge")).toHaveText("1");
			await expect(toast).toHaveCount(0);
		}
		const pending = page.getByTestId("access-pending");
		await pending.getByTestId("access-approve").click();
		await expect(page.getByTestId("confirm-dialog")).toContainText("Make Sam an owner?");
		await page.getByRole("button", { name: "Cancel" }).click();
		await expect(pending).toHaveCount(1);
		await pending.getByTestId("access-approve").click();
		await page.getByTestId("access-confirm").click();
		for (const owner of [page, phone]) {
			await expect(owner.getByTestId("access-requests-badge")).toHaveCount(0);
			await expect(owner.getByTestId("settings-people-badge")).toHaveCount(0);
		}
		await expect(sam.getByTestId("connection-status")).toHaveAttribute("data-status", "connected", {
			timeout: 15_000,
		});
	} finally {
		await samContext.close();
		await phoneContext.close();
		wire.close();
	}
});

test("a browser without credentials sees only the Locked page, and never opens the wire", async ({
	browser,
}) => {
	const anonymous = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		const page = await anonymous.newPage();
		const sockets: string[] = [];
		page.on("websocket", (socket) => sockets.push(socket.url()));
		await page.goto("/");
		const locked = page.getByTestId("access-locked");
		await expect(locked).toBeVisible();
		await expect(locked).toContainText("This ThinkRail host is private");
		await expect(locked.getByTestId("access-fingerprint")).toHaveText(
			/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/,
		);
		await expect(page.getByTestId("connection-status")).toHaveCount(0);
		expect(sockets).toEqual([]);
	} finally {
		await anonymous.close();
	}
});

test("an invite survives a host that does not answer: the page keeps the link, and signing in is tried again alone", async ({
	browser,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("access.spec needs the project's host baseURL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	const context = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE, baseURL });
	try {
		const invite = await wire.request("access.invite", { role: "viewer", requireApproval: false });
		const { linkFingerprint } = await wire.request("access.state", {});
		const vera = await context.newPage();
		await vera.route("**/access/whoami", (route) => route.abort());
		await vera.goto(`/join#${new URLSearchParams({ k: invite.token, fp: linkFingerprint })}`);
		await expect(vera.getByTestId("access-unanswered")).toBeVisible();
		await shot(vera, "link-unanswered");
		await vera.unroute("**/access/whoami");
		await expect(vera.getByTestId("access-person-name")).toBeVisible({ timeout: 15_000 });

		await vera.route("**/access/session", (route) => route.abort());
		await vera.getByTestId("access-person-name").fill("Vera");
		await vera.getByTestId("access-device-name").fill("Vera's laptop");
		await vera.getByTestId("access-submit").click();
		await expect(vera.getByTestId("access-error")).toContainText("did not answer");
		await shot(vera, "sign-in-retry");
		await vera.unroute("**/access/session");
		await vera.getByTestId("access-retry").click();
		await expect(vera.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{
				timeout: 15_000,
			},
		);
	} finally {
		await context.close();
		wire.close();
	}
});

test("behind tailscale serve, a new tailnet login waits for the owner, then opens the host until the mode is off", async ({
	browser,
	page,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	await openFixtureProject(page);
	await defaultWorkspaceRow(page).click();
	await expect(page.getByTestId("workspace-ready")).toBeVisible();
	const { hash } = new URL(page.url());
	expect(hash).toContain("/workspaces/");
	const settings = await openSettingsSection(page, "people");
	const panel = settings.getByTestId("access-tailscale-group");
	await expect(panel.getByTestId("access-tailscale-status")).not.toContainText("Looking for");
	await panel.getByTestId("access-tailscale-toggle").click();
	await expect(panel.getByTestId("access-tailscale-toggle")).toHaveAttribute(
		"aria-checked",
		"true",
	);
	await panel.getByTestId("access-tailscale-serve").click();
	await expect(panel.getByTestId("access-tailscale-serve")).toHaveAttribute("aria-checked", "true");
	await expect(panel.getByTestId("access-tailscale-new-people")).toHaveText("Ask me");
	await shot(page, "tailscale");

	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("access.spec needs the project's host baseURL");
	const serve = await fakeTailscaleServe(Number(new URL(baseURL).port), {
		login: "Olya@Example.com",
		name: "Olya",
	});
	const olyaContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		const olya = await olyaContext.newPage();
		await olya.goto(`${serve.origin}/${hash}`);
		await expect(olya.getByTestId("access-tailnet-pending")).toContainText("olya@example.com");
		const pending = settings.getByTestId("access-pending");
		await expect(pending).toContainText("olya@example.com");
		await expect(pending.getByTestId("access-pending-code")).toHaveCount(0);
		await shot(olya, "tailscale-pending");
		await pending.scrollIntoViewIfNeeded();
		await shot(page, "tailscale-people-pending");
		await olya.route("**/access/whoami", async (route) => {
			const response = await route.fetch();
			const who = (await response.json()) as AccessWhoami;
			await route.fulfill({
				response,
				json: { ...who, tailnet: { loginName: "dana@example.com", status: "pending" } },
			});
		});
		await expect(olya.getByTestId("access-tailnet-pending")).toContainText("dana@example.com", {
			timeout: 10_000,
		});
		await olya.unroute("**/access/whoami");
		await pending.getByTestId("access-approve").click();
		await expect(olya.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 15_000 },
		);
		await expect(olya.getByTestId("workspace-ready")).toBeVisible();
		expect(new URL(olya.url()).hash).toBe(hash);
		const person = settings.getByTestId("access-person").filter({ hasText: "Olya" });
		await expect(person).toContainText("olya@example.com");
		expect(await pageRequest(olya, "access.state")).toEqual({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});

		await panel.getByTestId("access-tailscale-toggle").click();
		await expect(panel.getByTestId("access-tailscale-toggle")).toHaveAttribute(
			"aria-checked",
			"false",
		);
		await expect(olya.getByTestId("access-locked")).toBeVisible({ timeout: 15_000 });
	} finally {
		await olyaContext.close();
		await serve.close();
	}
});

test("a Viewer is offered no New chat button, and a role change to Owner asks first", async ({
	browser,
	page,
}) => {
	await openFixtureProject(page);
	await defaultWorkspaceRow(page).click();
	await expect(page.getByTestId("start-chat")).toBeVisible();
	const port = Number(new URL(test.info().project.use.baseURL ?? "").port);
	const viewer = await joinAsGuest(browser, port, "viewer", "Vera");
	try {
		await viewer.page.getByTestId("project-item").first().click();
		await defaultWorkspaceRow(viewer.page).click();
		await expect(viewer.page.getByTestId("workspace-ready")).toBeVisible();
		await expect(viewer.page.getByTestId("start-chat")).toHaveCount(0);
		await expect(viewer.page.getByTestId("new-chat")).toHaveCount(0);

		const settings = await openSettingsSection(page, "people");
		const person = settings.getByTestId("access-person").filter({ hasText: "Vera" });
		await person.getByTestId("access-role-menu").click();
		await page.getByTestId("access-role-owner").click();
		await expect(page.getByTestId("confirm-dialog")).toContainText("Make Vera an owner?");
		await page.getByRole("button", { name: "Cancel" }).click();
		await expect(person.getByTestId("access-role-menu")).toContainText("Viewer");
		await person.getByTestId("access-role-menu").click();
		await page.getByTestId("access-role-owner").click();
		await page.getByTestId("access-confirm").click();
		await expect(person.getByTestId("access-role-menu")).toContainText("Owner");
	} finally {
		await viewer.leave();
	}
});

test("an invite says it covers the whole host, lasts a day, and asks before it makes an owner", async ({
	page,
}) => {
	await openAppFresh(page);
	const settings = await openSettingsSection(page, "people");
	await settings.getByTestId("access-invite-person").click();
	const invite = page.getByTestId("invite-dialog");
	await expect(invite.getByTestId("invite-scope")).toContainText("whole host");
	await expect(invite.getByTestId("invite-expiry-1440")).toHaveAttribute("aria-pressed", "true");
	await invite.getByTestId("invite-role-owner").check();
	await invite.getByTestId("invite-create").click();
	const confirm = page.getByTestId("confirm-dialog");
	await expect(confirm).toContainText("Invite an owner?");
	await expect(invite.getByTestId("invite-link")).toHaveCount(0);
	await confirm.getByRole("button", { name: "Cancel" }).click();
	await expect(invite.getByTestId("invite-link")).toHaveCount(0);
	await invite.getByTestId("invite-create").click();
	await page.getByTestId("invite-owner-confirm").click();
	await expect(invite.getByTestId("invite-link")).toBeVisible();
});
