import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	type AccessState,
	PROTOCOL_VERSION,
	type WebPushSubscriptionJson,
} from "@thinkrail/contracts";
import {
	enterDefaultWorkspace,
	openAppFresh,
	openChatMenu,
	openFixtureProject,
	openPersistedChat,
	openSettingsSection,
} from "./fixtures/app";
import { joinAsGuest } from "./fixtures/guests";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_FIXTURE_REPO, E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { clearRecordedPushes, pushReceiver, recordedPushes } from "./fixtures/webPush";
import { E2eWire } from "./fixtures/wire";

const BASE_TS = 1_705_000_000_000;
const SHOTS = join(E2E_SCREENSHOT_DIR, "remote-control");
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const CHAT = "remote control rollout";

/** Removes every device the test paired to the owner, every other person, invite and waiting join. */
async function forgetDevices(): Promise<void> {
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("remote-control.spec needs the project's host baseURL");
	const wire = await E2eWire.connect(Number(new URL(baseURL).port));
	try {
		const state: AccessState = await wire.request("access.state", {});
		for (const join of state.pending) await wire.request("access.denyJoin", { joinId: join.id });
		for (const invite of state.invites) {
			await wire.request("access.cancelInvite", { inviteId: invite.id });
		}
		for (const person of state.people) {
			if (!person.owner) await wire.request("access.removePerson", { personId: person.id });
			else {
				for (const device of person.devices) {
					await wire.request("access.revokeDevice", { deviceId: device.id });
				}
			}
		}
	} finally {
		wire.close();
	}
}

/** `push.subscribe` over a socket the page opens itself, so it acts as the page's own device. */
function subscribeFromPage(
	page: Page,
	subscription: WebPushSubscriptionJson,
): Promise<{ ok: boolean; errorCode?: string }> {
	return page.evaluate(
		async ({ subscription, protocol }) => {
			const scheme = location.protocol === "https:" ? "wss:" : "ws:";
			const id = crypto.randomUUID();
			const socket = new WebSocket(
				`${scheme}//${location.host}/ws?client=push-probe-${id}&protocol=${protocol}`,
			);
			return new Promise<{ ok: boolean; errorCode?: string }>((resolve, reject) => {
				socket.addEventListener("open", () =>
					socket.send(JSON.stringify({ id, method: "push.subscribe", params: { subscription } })),
				);
				socket.addEventListener("message", (event) => {
					const frame = JSON.parse(String(event.data)) as {
						id?: string;
						ok?: boolean;
						errorCode?: string;
					};
					if (frame.id !== id) return;
					socket.close();
					resolve({
						ok: frame.ok === true,
						...(frame.errorCode ? { errorCode: frame.errorCode } : {}),
					});
				});
				socket.addEventListener("error", () => reject(new Error("probe socket failed")));
			});
		},
		{ subscription, protocol: PROTOCOL_VERSION },
	);
}

test.afterEach(async () => {
	await forgetDevices();
	clearRecordedPushes();
});

test("the host serves the manifest and a service worker that shows a pushed chat and keeps its route", async ({
	context,
	page,
}) => {
	await openAppFresh(page);
	const manifest = await page.request.get("/manifest.webmanifest");
	expect(manifest.ok()).toBe(true);
	expect(await manifest.json()).toMatchObject({ name: "ThinkRail", display: "standalone" });
	const script = await page.request.get("/sw.js");
	expect(script.ok()).toBe(true);
	expect(script.headers()["content-type"]).toContain("javascript");

	await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
	const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
	// Headless Chromium denies notifications, so the worker's own showNotification is recorded instead.
	await worker.evaluate(() => {
		const scope = self as unknown as {
			shown: unknown[];
			registration: { showNotification: (title: string, options: unknown) => Promise<void> };
		};
		scope.shown = [];
		scope.registration.showNotification = (title, options) => {
			scope.shown.push({ title, options });
			return Promise.resolve();
		};
	});
	const cdp = await context.newCDPSession(page);
	const registrations = new Map<string, string>();
	cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations: updated }) => {
		for (const registration of updated) {
			registrations.set(registration.scopeURL, registration.registrationId);
		}
	});
	await cdp.send("ServiceWorker.enable");
	const origin = new URL(page.url()).origin;
	await expect.poll(() => registrations.get(`${origin}/`)).toBeTruthy();
	const route = "/#/v1/projects/p/workspaces/w/chats/s";
	await cdp.send("ServiceWorker.deliverPushMessage", {
		origin,
		registrationId: registrations.get(`${origin}/`) ?? "",
		data: JSON.stringify({ title: "Fix login", body: "Waiting for your input", route }),
	});
	await expect
		.poll(() => worker.evaluate(() => (self as unknown as { shown: unknown[] }).shown))
		.toEqual([
			{
				title: "Fix login",
				options: {
					body: "Waiting for your input",
					icon: "/icon-192.png",
					tag: route,
					data: { route },
				},
			},
		]);

	const settings = await openSettingsSection(page, "notifications");
	const push = settings.getByTestId("web-push-row");
	await expect(push).toContainText("Push to this device");
	await expect(push).toContainText("Only a device you added in People & devices gets push.");
	await expect(push.getByTestId("web-push-toggle")).toBeDisabled();
});

test("a link only this computer can open says so and leads to Settings, and a public one draws its QR code", async ({
	page,
}) => {
	let publicUrls = "[]";
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		server.onMessage((message) =>
			browser.send(message.toString().replaceAll('"publicUrls":[]', `"publicUrls":${publicUrls}`)),
		);
	});
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS }],
	});
	const dialog = page.getByTestId("remote-control-dialog");
	const openDialog = async () => {
		await (await openChatMenu(page)).getByTestId("remote-control").click();
		await expect(dialog.getByTestId("invite-link")).toBeVisible();
	};
	try {
		await page.reload();
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, CHAT);
		await openDialog();
		await expect(dialog.getByTestId("invite-local-only")).toContainText("only on this computer");
		await expect(dialog.getByTestId("invite-qr")).toHaveCount(0);
		await dialog.getByTestId("invite-local-settings").click();
		await expect(dialog).toHaveCount(0);
		const people = page.getByTestId("settings-people");
		await expect(people).toBeVisible();
		await expect(people.locator('[data-setting-row="relay-link"]')).toBeInViewport();

		publicUrls = '["https://host.example"]';
		await page.reload();
		await expect(page.getByText("Plan the rollout.")).toBeVisible();
		await openDialog();
		await expect(dialog.getByTestId("invite-link")).toHaveValue(/^https:\/\/host\.example\/join#/);
		await expect(dialog.getByTestId("invite-qr")).toBeVisible();
		await expect(dialog.getByTestId("invite-local-only")).toHaveCount(0);
	} finally {
		rmSync(session.path, { force: true });
	}
});

test("a second owner's links add devices to that owner, and a dialog closed before its link arrives leaves none", async ({
	browser,
	page,
}) => {
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS }],
	});
	const port = Number(new URL(test.info().project.use.baseURL ?? "").port);
	const wire = await E2eWire.connect(port);
	const ivan = await joinAsGuest(browser, port, "owner", "Ivan");
	let held: (() => void)[] | null = null;
	try {
		const inviteFor = async () => {
			const state: AccessState = await wire.request("access.state", {});
			const [invite, ...others] = state.invites;
			expect(others).toEqual([]);
			return state.people.find((person) => person.id === invite?.forPersonId)?.name;
		};
		const remote = ivan.page.getByTestId("remote-control-dialog");
		await ivan.page.routeWebSocket(/\/ws(\?|$)/, (route) => {
			const server = route.connectToServer();
			server.onMessage((message) => {
				if (held && message.toString().includes('"inviteId"')) held.push(() => route.send(message));
				else route.send(message);
			});
		});
		await ivan.page.goto("/");
		await ivan.page.getByTestId("project-item").first().click();
		await enterDefaultWorkspace(ivan.page);
		await openPersistedChat(ivan.page, CHAT);
		await (await openChatMenu(ivan.page)).getByTestId("remote-control").click();
		await expect(remote.getByTestId("invite-link")).toBeVisible();
		await expect(remote.getByTestId("remote-control-device")).toHaveAttribute(
			"data-name",
			"Ivan's laptop",
		);
		mkdirSync(SHOTS, { recursive: true });
		await shot(ivan.page, "second-owner");
		expect(await inviteFor()).toBe("Ivan");
		await remote.getByTestId("remote-control-done").click();
		await expect.poll(inviteFor).toBeUndefined();

		held = [];
		await (await openChatMenu(ivan.page)).getByTestId("remote-control").click();
		await expect.poll(() => held?.length).toBe(1);
		expect(await inviteFor()).toBe("Ivan");
		await remote.getByTestId("remote-control-done").click();
		await expect(remote).toHaveCount(0);
		for (const release of held.splice(0)) release();
		await expect.poll(inviteFor).toBeUndefined();
		held = null;

		const settings = await openSettingsSection(ivan.page, "people");
		await settings.getByTestId("access-add-device").click();
		await ivan.page.getByTestId("invite-dialog").getByTestId("invite-create").click();
		await expect(ivan.page.getByTestId("invite-dialog").getByTestId("invite-link")).toBeVisible();
		expect(await inviteFor()).toBe("Ivan");
	} finally {
		wire.close();
		await ivan.leave();
		rmSync(session.path, { force: true });
	}
});

test("a phone's request leaves Remote control when its time to be approved is over", async ({
	browser,
	page,
}) => {
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS }],
	});
	const phoneContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		await page.clock.install();
		await page.reload();
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, CHAT);
		await (await openChatMenu(page)).getByTestId("remote-control").click();
		const dialog = page.getByTestId("remote-control-dialog");
		const link = await dialog.getByTestId("invite-link").inputValue();
		const phone = await phoneContext.newPage();
		await phone.goto(link);
		await phone.getByTestId("access-device-name").fill("Test phone");
		await phone.getByTestId("access-submit").click();
		await expect(dialog.getByTestId("remote-control-pending")).toContainText("Test phone");
		await page.clock.fastForward("11:00");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("remote-control-pending")).toHaveCount(0);
	} finally {
		await phoneContext.close();
		rmSync(session.path, { force: true });
	}
});

test("Remote control adds a device to the owner that lands on the chat, and Open on my devices pushes the chat to it", {
	tag: "@dev-seam",
}, async ({ browser, page }) => {
	await openFixtureProject(page);
	const session = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: CHAT,
		messages: [
			{ role: "user", text: "Plan the rollout.", timestamp: BASE_TS },
			{ role: "assistant", text: "Canary first, then everyone.", timestamp: BASE_TS + 1 },
		],
	});
	const phoneContext = await browser.newContext({
		storageState: ANONYMOUS_STORAGE_STATE,
		viewport: { width: 393, height: 852 },
		hasTouch: true,
		isMobile: true,
	});
	try {
		await page.reload();
		await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
		await enterDefaultWorkspace(page);
		await openPersistedChat(page, CHAT);
		await expect(page.getByText("Canary first, then everyone.")).toBeVisible();
		const chatRoute = `/${new URL(page.url()).hash}`;
		expect(chatRoute).toMatch(/^\/#\/v1\/projects\/[^/]+\/workspaces\/[^/]+\/chats\/[^/]+$/);

		await (await openChatMenu(page)).getByTestId("remote-control").click();
		const dialog = page.getByTestId("remote-control-dialog");
		await expect(dialog.getByTestId("invite-local-only")).toBeVisible();
		const link = await dialog.getByTestId("invite-link").inputValue();
		const url = new URL(link);
		expect(url.pathname).toBe("/join");
		expect(url.search).toBe("");
		const fragment = new URLSearchParams(url.hash.slice(1));
		expect(fragment.get("k")).toBeTruthy();
		expect(fragment.get("fp")).toMatch(/^[\w-]{43}$/);
		expect(fragment.get("device")).toBe("1");
		expect(fragment.get("to")).toBe(chatRoute);

		const phone = await phoneContext.newPage();
		await phone.goto(link);
		const join = phone.getByTestId("access-join");
		await expect(join).toBeVisible();
		await expect(join.getByTestId("access-person-name")).toHaveCount(0);
		await join.getByTestId("access-device-name").fill("Test phone");
		await join.getByTestId("access-submit").tap();
		const code = await phone.getByTestId("access-join-code").textContent();
		expect(code).toMatch(/^\d{6}$/);

		const pending = dialog.getByTestId("remote-control-pending");
		await expect(pending).toHaveAttribute("data-code", code ?? "");
		mkdirSync(SHOTS, { recursive: true });
		await shot(page, "dialog-pending");
		await pending.getByTestId("remote-control-approve").click();
		await expect(pending).toHaveCount(0);

		await expect(phone.getByTestId("mobile-screen")).toHaveAttribute("data-screen", "chat", {
			timeout: 15_000,
		});
		await expect(phone.getByTestId("mobile-title")).toHaveText(CHAT);
		await expect(phone.getByText("Canary first, then everyone.")).toBeVisible();
		expect(`/${new URL(phone.url()).hash}`).toBe(chatRoute);
		await expect(
			dialog.getByTestId("remote-control-device").filter({ hasText: "Test phone" }),
		).toBeVisible();

		clearRecordedPushes();
		const receiver = pushReceiver();
		expect(await subscribeFromPage(phone, receiver.subscription)).toEqual({ ok: true });
		expect(
			await subscribeFromPage(phone, {
				...receiver.subscription,
				endpoint: "https://127.0.0.1:9/push",
			}),
		).toEqual({ ok: false, errorCode: "WEB_PUSH_ENDPOINT_REFUSED" });

		await dialog.getByTestId("remote-control-open-on-devices").click();
		await expect(dialog.getByTestId("remote-control-sent")).toHaveText("Sent to 1 device");
		await shot(page, "dialog-sent");
		await shot(phone, "phone-chat");
		const pushes = recordedPushes();
		expect(pushes.map((push) => push.url)).toEqual([receiver.subscription.endpoint]);
		expect(pushes[0]?.headers).toMatchObject({ "Content-Encoding": "aes128gcm", Urgency: "high" });
		expect(receiver.open(pushes[0] as (typeof pushes)[number])).toEqual({
			title: CHAT,
			body: "Tap to continue this chat here.",
			route: chatRoute,
		});

		await dialog.getByTestId("remote-control-done").click();
		await expect(dialog).toHaveCount(0);
	} finally {
		await phoneContext.close();
		rmSync(session.path, { force: true });
	}
});
