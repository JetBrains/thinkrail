import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type AccessState, PROTOCOL_VERSION } from "@thinkrail/contracts";
import { closeSettings, openAppFresh, openSettingsSection } from "./fixtures/app";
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
	await expect(invite.getByTestId("invite-qr")).toBeVisible();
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

test("behind tailscale serve, a new tailnet login waits for the owner, then opens the host until the mode is off", async ({
	browser,
	page,
}) => {
	mkdirSync(SHOTS, { recursive: true });
	await openAppFresh(page);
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
		await olya.goto(`${serve.origin}/`);
		await expect(olya.getByTestId("access-tailnet-pending")).toContainText("olya@example.com");
		const pending = settings.getByTestId("access-pending");
		await expect(pending).toContainText("olya@example.com");
		await expect(pending.getByTestId("access-pending-code")).toHaveCount(0);
		await shot(olya, "tailscale-pending");
		await pending.scrollIntoViewIfNeeded();
		await shot(page, "tailscale-people-pending");
		await pending.getByTestId("access-approve").click();
		await expect(olya.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 15_000 },
		);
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
