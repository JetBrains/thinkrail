import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";
import {
	type AccessState,
	type ExtUiRequest,
	GUEST_APPROVAL_OPTIONS,
	PROTOCOL_VERSION,
	type SessionStateRecord,
	type SessionSummary,
	type WireModel,
} from "@thinkrail/contracts";
import {
	closeSettings,
	enterDefaultWorkspace,
	loadPersistedWorkspaces,
	openChatMenu,
	openFixtureProject,
	openSettingsSection,
	PHONE_VIEWPORT,
	revealWorkbenchTool,
} from "./fixtures/app";
import { type Guest, type GuestOptions, joinAsGuest } from "./fixtures/guests";
import { ANONYMOUS_STORAGE_STATE } from "./fixtures/owner";
import { E2E_SCREENSHOT_DIR } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

const SHOTS = join(E2E_SCREENSHOT_DIR, "share");
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const BASE_TS = 1_706_000_000_000;
const SHARED = "Launch checklist";
const PRIVATE = "Private notes";
const MODEL = { provider: "e2e-apikey", id: "e2e-key-model" } as const;

type Dialog = Extract<ExtUiRequest, { kind: "select" }>;

function hostPort(): number {
	const { baseURL } = test.info().project.use;
	if (!baseURL) throw new Error("share.spec needs the project's host baseURL");
	return Number(new URL(baseURL).port);
}

/** Removes everyone but the owner person, every invite and join, and signs the fake key provider out. */
async function forgetShares(): Promise<void> {
	const wire = await E2eWire.connect(hostPort());
	try {
		const state: AccessState = await wire.request("access.state", {});
		for (const join of state.pending) await wire.request("access.denyJoin", { joinId: join.id });
		for (const invite of state.invites) {
			await wire.request("access.cancelInvite", { inviteId: invite.id });
		}
		for (const person of state.people) {
			if (!person.owner) await wire.request("access.removePerson", { personId: person.id });
		}
		await wire.request("provider.logout", { providerId: MODEL.provider }).catch(() => {});
	} finally {
		wire.close();
	}
}

/** Signs the e2e-only key provider in through Settings, so a chat on its model takes a guest's message. */
async function signInKeyProvider(page: Page): Promise<void> {
	await page.getByTestId("open-settings").click();
	await expect(page.getByTestId("settings-providers")).toBeVisible();
	const showMore = page.getByTestId("providers-show-more");
	if (await showMore.isVisible()) await showMore.click();
	await page.locator('[data-testid="provider-apikey"][data-provider="e2e-apikey"]').click();
	await page.getByTestId("login-input").fill("e2e-share-secret");
	await page.getByTestId("login-submit").click();
	await expect(page.getByTestId("login-success")).toBeVisible();
	await page.getByTestId("login-close").click();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("settings-providers")).toHaveCount(0);
}

interface Seam {
	ask(request: Dialog): void;
	replies: { id: string; value: unknown }[];
}

/** The extension-UI test seam: hands the owner's page the guest approval a model's tool call would raise (e2e SPEC § Share). */
async function routeApprovals(page: Page): Promise<Seam> {
	let browser: WebSocketRoute | null = null;
	const replies: Seam["replies"] = [];
	const asking = new Map<string, Dialog>();
	const withDialog = (record: SessionStateRecord): SessionStateRecord => {
		const request = asking.get(record.sessionId);
		return request
			? {
					...record,
					state: {
						...record.state,
						needsInput: { interactionId: request.id, kind: "dialog", request },
					},
				}
			: record;
	};
	await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
		browser = route;
		const server = route.connectToServer();
		route.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as {
					method?: string;
					params?: { response?: { id: string; value: unknown } };
				};
				const response = frame.params?.response;
				if (frame.method === "session.extUiReply" && response) {
					replies.push(response);
					for (const [sessionId, request] of asking) {
						if (request.id === response.id) asking.delete(sessionId);
					}
				}
			} catch {}
			server.send(message);
		});
		server.onMessage((message) => {
			try {
				const frame = JSON.parse(message.toString()) as { channel?: string; data?: unknown };
				if (frame.channel === "session.state" && frame.data) {
					route.send(
						JSON.stringify({ ...frame, data: withDialog(frame.data as SessionStateRecord) }),
					);
					return;
				}
			} catch {}
			route.send(message);
		});
	});
	return {
		ask(request) {
			if (!browser) throw new Error("the app has not connected yet");
			asking.set(request.sessionId, request);
			browser.send(JSON.stringify({ channel: "pi.extensionUi", data: request }));
		},
		replies,
	};
}

/** Asks the host over a socket the page opens itself, so it acts with the page's own credentials. */
function pageRequest<T>(page: Page, method: string, params: unknown): Promise<T | null> {
	return page.evaluate(
		async ({ method, params, protocol }) => {
			const scheme = location.protocol === "https:" ? "wss:" : "ws:";
			const id = crypto.randomUUID();
			const socket = new WebSocket(
				`${scheme}//${location.host}/ws?client=share-probe-${id}&protocol=${protocol}`,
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

/** A projectless chat on the fake key provider's model, with one persisted exchange. */
async function seedChat(wire: E2eWire, title: string, text: string) {
	const { workspace, sessionId } = await wire.request("chat.create", {});
	await wire.request("session.dispose", { sessionId });
	seedWorkspaceSession(workspace.worktreePath, {
		id: sessionId,
		name: title,
		messages: [
			{ role: "modelChange", provider: MODEL.provider, modelId: MODEL.id, timestamp: BASE_TS },
			{ role: "user", text: `Start ${title}.`, timestamp: BASE_TS + 1 },
			{ role: "assistant", text, timestamp: BASE_TS + 2 },
		],
	});
	return { workspace, sessionId };
}

test.afterEach(forgetShares);

test("the owner shares a chat as Prompter: the guest sees only it, writes as herself, waits on the owner's approval, and revoking shuts her out", {
	tag: "@dev-seam",
}, async ({ browser, page }) => {
	mkdirSync(SHOTS, { recursive: true });
	const seam = await routeApprovals(page);
	await openFixtureProject(page);
	await signInKeyProvider(page);
	const wire = await E2eWire.connect(hostPort());
	const shared = await (async () => {
		try {
			const models: WireModel[] = await wire.request("model.list", {});
			expect(models.some((model) => model.provider === MODEL.provider)).toBe(true);
			const chat = await seedChat(wire, SHARED, "Checklist drafted: tests, docs, release notes.");
			await seedChat(wire, PRIVATE, "Only the owner reads this.");
			return chat;
		} finally {
			wire.close();
		}
	})();

	await page.reload();
	await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "connected");
	await page.getByTestId("chat-item").filter({ hasText: SHARED }).click();
	await expect(page.getByText("Checklist drafted: tests, docs, release notes.")).toBeVisible();
	const chatRoute = `/${new URL(page.url()).hash}`;

	await (await openChatMenu(page)).getByTestId("share-chat").click();
	const dialog = page.getByTestId("share-dialog");
	await expect(dialog.getByTestId("share-role-prompter")).toBeChecked();
	await expect(dialog.getByTestId("share-approval")).toHaveAttribute("aria-checked", "true");
	await dialog.getByTestId("share-name").fill("Misha");
	await dialog.getByTestId("share-expiry-1440").click();
	await shot(page, "share-dialog");
	await dialog.getByTestId("share-create").click();
	await expect(dialog.getByTestId("invite-local-only")).toBeVisible();
	const link = await dialog.getByTestId("invite-link").inputValue();
	const fragment = new URLSearchParams(new URL(link).hash.slice(1));
	expect(new URL(link).pathname).toBe("/join");
	expect(fragment.get("to")).toBe(chatRoute);

	const guestContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		const guest = await guestContext.newPage();
		await guest.goto(link);
		const join = guest.getByTestId("access-join");
		await expect(join.getByTestId("access-person-name")).toHaveValue("Misha");
		await join.getByTestId("access-device-name").fill("Misha's laptop");
		await join.getByTestId("access-submit").click();
		const code = await guest.getByTestId("access-join-code").textContent();
		const pending = dialog.getByTestId("share-pending");
		await expect(pending).toHaveAttribute("data-code", code ?? "");
		await shot(page, "share-pending");
		await pending.getByTestId("share-approve").click();
		await expect(dialog.getByTestId("share-person").filter({ hasText: "Misha" })).toContainText(
			"Prompter · this chat",
		);

		await expect(guest.getByTestId("connection-status")).toHaveAttribute(
			"data-status",
			"connected",
			{ timeout: 15_000 },
		);
		await expect(guest.getByText("Checklist drafted: tests, docs, release notes.")).toBeVisible({
			timeout: 15_000,
		});
		expect(`/${new URL(guest.url()).hash}`).toBe(chatRoute);
		await expect(guest.getByTestId("chat-item")).toHaveCount(1);
		await expect(guest.getByTestId("chat-item")).toContainText(SHARED);
		await expect(guest.getByTestId("project-item")).toHaveCount(0);
		await expect((await openChatMenu(guest)).getByTestId("share-chat")).toHaveCount(0);
		await guest.keyboard.press("Escape");
		const sessions = await pageRequest<SessionSummary[]>(guest, "session.list", {
			workspaceId: shared.workspace.id,
		});
		expect(sessions?.map((summary) => summary.sessionId)).toEqual([shared.sessionId]);
		const states = await pageRequest<SessionStateRecord[]>(guest, "session.stateList", {});
		expect(states?.map((record) => record.sessionId)).toEqual([shared.sessionId]);
		await expect(page.getByTestId("chat-person")).toHaveAttribute("data-name", "Misha");
		await shot(guest, "guest-chat");

		await dialog.getByTestId("share-done").click();
		const composer = guest.getByTestId("chat-input");
		await composer.fill("Add a rollback step, please.");
		await expect(page.getByTestId("chat-typing")).toContainText("Misha is typing");
		await composer.press("Enter");
		await expect(page.getByTestId("chat-typing")).toHaveCount(0);
		const authored = page
			.locator('[data-testid="chat-message"][data-role="user"]')
			.filter({ hasText: "Add a rollback step, please." });
		await expect(authored.getByTestId("message-author")).toHaveText("Misha · Misha's laptop", {
			timeout: 15_000,
		});
		await expect(
			guest
				.locator('[data-testid="chat-message"][data-role="user"]')
				.filter({ hasText: "Add a rollback step, please." })
				.getByTestId("message-author"),
		).toHaveCount(0);
		await shot(page, "owner-sees-author");

		seam.ask({
			id: "extui-guest-approval",
			sessionId: shared.sessionId,
			kind: "select",
			title: "Allow bash for Misha's request?",
			options: [...GUEST_APPROVAL_OPTIONS],
			toolCallId: "call-guest-bash",
			toolInput: { command: "ls -la ~/.ssh" },
			answerAccess: "admin",
			guestApproval: { guests: ["Misha"], tool: "bash" },
		});
		const card = page.locator('[data-testid="ext-ui-prompt"][data-approval="guest"]');
		await expect(card.getByTestId("ext-ui-title")).toHaveText("Misha's request wants to run bash");
		await expect(card.getByTestId("ext-ui-tool-input")).toContainText("ls -la ~/.ssh");
		await expect(card.getByTestId("ext-ui-option")).toHaveText([
			"Allow once",
			"Allow for Misha in this chat",
			"Deny",
		]);
		await expect(guest.getByTestId("ext-ui-prompt")).toHaveCount(0);
		await shot(page, "owner-approval");
		await card.locator('[data-option="once"]').click();
		await expect(card).toHaveCount(0);
		expect(seam.replies).toEqual([{ id: "extui-guest-approval", value: "once" }]);

		await (await openChatMenu(page)).getByTestId("share-chat").click();
		const people = page.getByTestId("share-dialog");
		await people
			.getByTestId("share-person")
			.filter({ hasText: "Misha" })
			.getByTestId("share-revoke")
			.click();
		await expect(people.getByTestId("share-person").filter({ hasText: "Misha" })).toHaveCount(0);
		await expect(guest.getByTestId("access-locked")).toBeVisible({ timeout: 15_000 });
		await shot(guest, "guest-locked");
	} finally {
		await guestContext.close();
	}
});

test("a guest opens a second share in the same browser: the owner approves it in People for the same person, a role on the whole host asks first, and a used link says so", async ({
	browser,
	page,
}) => {
	const wire = await E2eWire.connect(hostPort());
	const guestContext = await browser.newContext({ storageState: ANONYMOUS_STORAGE_STATE });
	try {
		await openFixtureProject(page);
		await seedChat(wire, SHARED, "Checklist drafted.");
		await seedChat(wire, PRIVATE, "Notes for two.");
		await page.reload();
		const dialog = page.getByTestId("share-dialog");
		const shareLink = async (title: string) => {
			await page.getByTestId("chat-item").filter({ hasText: title }).click();
			await expect(page.getByText(`Start ${title}.`)).toBeVisible();
			await (await openChatMenu(page)).getByTestId("share-chat").click();
			await dialog.getByTestId("share-create").click();
			return dialog.getByTestId("invite-link").inputValue();
		};
		const guest = await guestContext.newPage();
		const open = async (link: string) => {
			await guest.goto("about:blank");
			await guest.goto(link);
		};

		await open(await shareLink(SHARED));
		await guest.getByTestId("access-person-name").fill("Sam");
		await guest.getByTestId("access-submit").click();
		await dialog.getByTestId("share-approve").click();
		await expect(guest.getByText("Checklist drafted.")).toBeVisible({ timeout: 15_000 });
		await dialog.getByTestId("share-done").click();

		const second = await shareLink(PRIVATE);
		await dialog.getByTestId("share-done").click();
		await open(second);
		const code = await guest.getByTestId("access-join-code").textContent();
		const settings = await openSettingsSection(page, "people");
		const pending = settings.getByTestId("access-pending");
		await expect(pending).toHaveAttribute("data-code", code ?? "");
		await expect(pending).toContainText("Sam");
		await expect(pending).toContainText("1 chat: Prompter");
		const person = settings.getByTestId("access-person").filter({ hasText: "Sam" });
		await expect(person.getByTestId("access-person-shares")).toHaveText("1 chat: Prompter");
		await pending.getByTestId("access-approve").click();
		await expect(person.getByTestId("access-person-shares")).toHaveText("2 chats: Prompter");
		await expect(guest.getByText("Notes for two.")).toBeVisible({ timeout: 15_000 });
		await expect(guest.getByTestId("chat-item")).toHaveCount(2);

		const roles = person.getByTestId("access-role-menu");
		await expect(roles).toHaveText("Give a role");
		await roles.click();
		await expect(page.getByRole("menuitemradio")).toHaveCount(4);
		await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(0);
		await page.getByTestId("access-role-viewer").click();
		const confirm = page.getByTestId("confirm-dialog");
		await expect(confirm).toContainText("Give Sam access to the whole host?");
		await confirm.getByRole("button", { name: "Cancel" }).click();
		await expect(roles).toHaveText("Give a role");
		const { people } = await wire.request("access.state", {});
		expect(people.filter((person) => !person.owner)).toMatchObject([
			{ name: "Sam", role: null, devices: [{}], grants: [{}, {}] },
		]);
		await closeSettings(page);

		await page.clock.setSystemTime(Date.now() + 25 * 60 * 60_000);
		await (await openChatMenu(page)).getByTestId("share-chat").click();
		await expect(dialog.getByTestId("share-person")).toHaveCount(1);
		await shot(page, "ended-share-dialog");
		await dialog.getByTestId("share-done").click();
		await openSettingsSection(page, "people");
		await expect(person).toHaveCount(1);
		await expect(person.getByTestId("access-person-shares")).toHaveCount(0);
		await shot(page, "ended-share-people");
		await closeSettings(page);
		await page.clock.setSystemTime(Date.now());

		await open(second);
		await expect(guest.getByText("Notes for two.")).toBeVisible();
		const unused = await shareLink(PRIVATE);
		const { invites } = await wire.request("access.state", {});
		for (const invite of invites) {
			await wire.request("access.cancelInvite", { inviteId: invite.id });
		}
		for (const person of people) {
			const scope = person.grants?.find(({ scope }) => unused.includes(scope.id))?.scope;
			if (scope) await wire.request("access.revokeGrant", { personId: person.id, scope });
		}
		await open(unused);
		await expect(guest.getByTestId("access-error")).toContainText("no longer valid");
		await guest.getByTestId("access-open-app").click();
		await expect(guest.getByTestId("chat-item")).toHaveCount(1);
	} finally {
		wire.close();
		await guestContext.close();
	}
});

/** Every request the page made that the host refused for its role, by method. */
function watchRefused(page: Page, refused: string[]): void {
	page.on("websocket", (socket) => {
		const methods = new Map<string, string>();
		socket.on("framesent", ({ payload }) => {
			const { id, method } = JSON.parse(payload.toString()) as { id?: string; method?: string };
			if (id && method) methods.set(id, method);
		});
		socket.on("framereceived", ({ payload }) => {
			const { id, errorCode } = JSON.parse(payload.toString()) as {
				id?: string;
				errorCode?: string;
			};
			if (id && errorCode === "ACCESS_DENIED") refused.push(methods.get(id) ?? id);
		});
	});
}

test("a guest of one chat in a project is shown only the panels the share opens, and the page asks nothing the host refuses", async ({
	browser,
	page,
}) => {
	const wire = await E2eWire.connect(hostPort());
	const guests: Guest[] = [];
	const refused = { desktop: [] as string[], phone: [] as string[] };
	try {
		await openFixtureProject(page);
		await enterDefaultWorkspace(page);
		const workspace = loadPersistedWorkspaces().find(({ kind }) => kind === "default");
		if (!workspace) throw new Error("the fixture project has no Default workspace");
		const { sessionId } = await wire.request("session.create", { workspaceId: workspace.id });
		await wire.request("session.dispose", { sessionId });
		seedWorkspaceSession(workspace.worktreePath, {
			id: sessionId,
			name: SHARED,
			messages: [
				{ role: "user", text: `Start ${SHARED}.`, timestamp: BASE_TS },
				{ role: "assistant", text: "Checklist drafted.", timestamp: BASE_TS + 1 },
			],
		});
		const join = async (name: string, refusals: string[], device: GuestOptions = {}) => {
			const guest = await joinAsGuest(browser, hostPort(), "prompter", name, {
				...device,
				scope: { kind: "session", id: sessionId },
				to: `/#/v1/projects/${workspace.projectId}/workspaces/${workspace.id}/chats/${sessionId}`,
				onPage: (guestPage) => watchRefused(guestPage, refusals),
			});
			guests.push(guest);
			await expect(guest.page.getByText("Checklist drafted.")).toBeVisible({ timeout: 15_000 });
			return guest.page;
		};

		const desktop = await join("Mira", refused.desktop);
		await expect(desktop.getByTestId("plan-rail-pane")).toBeVisible();
		await shot(desktop, "one-chat-desktop");
		for (const tool of ["specs", "files", "artifacts", "review"]) {
			await expect(desktop.getByTestId(`tool-rail-${tool}`)).toHaveCount(0);
		}
		await desktop.getByTestId("tool-rail-plan").click();
		await expect(desktop.getByTestId("plan-rail-pane")).toBeHidden();
		await desktop.keyboard.press("Control+j");
		await expect(desktop.getByTestId("plan-rail-pane")).toBeVisible();
		await revealWorkbenchTool(desktop, "context");
		await expect(desktop.getByTestId("context-rail-pane")).toBeVisible();
		await revealWorkbenchTool(desktop, "resources");
		await expect(desktop.getByTestId("resources-pane")).toBeVisible();
		await desktop.reload();
		await expect(desktop.getByTestId("resources-pane")).toBeVisible();
		await expect(desktop.getByText("Checklist drafted.")).toBeVisible();

		const phone = await join("Noor", refused.phone, {
			viewport: PHONE_VIEWPORT,
			hasTouch: true,
			isMobile: true,
		});
		await shot(phone, "one-chat-phone");
		await expect(phone.getByTestId("mobile-chips").getByRole("button")).toHaveText([
			"Chats",
			"Plan",
			"Resources",
		]);
		for (const [tool, content] of [
			["chats", SHARED],
			["plan", null],
			["resources", null],
		] as const) {
			await phone.getByTestId(`mobile-chip-${tool}`).tap();
			const screen = phone.getByTestId("mobile-screen");
			await expect(screen).toHaveAttribute("data-screen", "tool");
			await expect(
				content === null ? screen.getByTestId(`${tool}-pane`) : screen.getByText(content),
			).toBeVisible();
			await phone.getByTestId("mobile-back").tap();
		}
		expect(refused).toEqual({ desktop: [], phone: [] });
	} finally {
		wire.close();
		for (const guest of guests) await guest.leave();
	}
});
