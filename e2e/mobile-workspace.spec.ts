import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type {
	ReviewComment,
	SessionStats,
	WsClientMessage,
	WsMethodName,
	WsParams,
} from "@thinkrail/contracts";
import { defaultWorkspaceRow, openAppFresh, openChatMenu } from "./fixtures/app";
import { E2E_DATA_DIR, E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";
import { E2eWire } from "./fixtures/wire";

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

const BASE_TS = 1_704_000_000_000;
const screen = (page: Page) => page.getByTestId("mobile-screen");
const title = (page: Page) => page.getByTestId("mobile-title");
const chatRows = (page: Page) => page.getByTestId("mobile-chat-item");

const seeded: string[] = [];

test.beforeEach(async ({ page }) => {
	await openAppFresh(page);
	await page.getByTestId("add-project-menu").tap();
	await page.getByTestId("menu-open-project").tap();
	await expect(defaultWorkspaceRow(page)).toBeVisible({ timeout: 15_000 });
});

test.afterEach(() => {
	for (const path of seeded.splice(0)) rmSync(path, { force: true });
	rmSync(join(E2E_DATA_DIR, "reviews"), { force: true, recursive: true });
});

function seedChat(name: string, at: number, answer = `Answer about ${name}`): string {
	const { id, path } = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name,
		messages: [
			{ role: "user", text: `Ask about ${name}`, timestamp: BASE_TS + at },
			{ role: "assistant", text: answer, timestamp: BASE_TS + at + 10 },
		],
	});
	seeded.push(path);
	return id;
}

async function openWorkspace(page: Page): Promise<void> {
	await page.reload();
	await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
	await expect(screen(page)).toHaveAttribute("data-screen", "chat");
}

async function seedReviewComment(page: Page, comment: Partial<ReviewComment>): Promise<void> {
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const [project] = await wire.request("project.list", {});
		if (!project) throw new Error("missing fixture project");
		const workspace = (await wire.request("workspace.list", { projectId: project.id })).find(
			(candidate) => candidate.kind === "default",
		);
		if (!workspace) throw new Error("missing default workspace");
		mkdirSync(join(E2E_DATA_DIR, "reviews"), { recursive: true });
		writeFileSync(
			join(E2E_DATA_DIR, "reviews", `${workspace.id}.json`),
			JSON.stringify({
				review: { id: "rev_phone", workspaceId: workspace.id, status: "open", createdAt: 1 },
				comments: [
					{
						id: "phone-comment",
						reviewId: "rev_phone",
						kind: "diff",
						anchor: {
							path: "notes.txt",
							side: "worktree",
							selectors: [{ kind: "lineRange", startLine: 1, endLine: 1 }],
						},
						status: "draft",
						anchorState: "anchored",
						createdAt: 1,
						...comment,
					},
				],
			}),
		);
	} finally {
		wire.close();
	}
}

async function withChangedNotes(run: () => Promise<void>): Promise<void> {
	const notes = join(E2E_FIXTURE_REPO, "notes.txt");
	const committed = readFileSync(notes);
	writeFileSync(notes, "a note edited from a phone\n");
	try {
		await run();
	} finally {
		writeFileSync(notes, committed);
	}
}

/** Keeps a method's requests from the host until `release`, as a slow connection does. */
async function holdableMethod(page: Page, ...methods: WsMethodName[]) {
	let holding = false;
	const held: (() => void)[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (holding && "method" in frame && methods.includes(frame.method)) {
				held.push(() => server.send(message));
			} else server.send(message);
		});
	});
	return {
		hold: () => {
			holding = true;
		},
		waiting: () => expect.poll(() => held.length).toBeGreaterThan(0),
		release: () => {
			holding = false;
			for (const send of held.splice(0)) send();
		},
	};
}

test("a review comment saved before a reload is in Changes, ready to send", async ({ page }) => {
	await withChangedNotes(async () => {
		seedChat("Release notes", 1);
		await seedReviewComment(page, { body: "Say which release." });
		await openWorkspace(page);
		await page.getByTestId("mobile-chip-changes").tap();
		await expect(page.getByTestId("changes-review")).toBeVisible();
		await expect(page.getByTestId("changes-review-send")).toBeVisible();
		await expect(page.getByTestId("changes-review").getByText("Say which release.")).toBeVisible();
	});
});

test("the plan's comments button opens Changes", async ({ page }) => {
	await withChangedNotes(async () => {
		seedChat("Release notes", 1);
		await seedReviewComment(page, { author: "agent", body: "RISK: no date." });
		await openWorkspace(page);
		await page.getByTestId("mobile-chip-plan").tap();
		await expect(page.getByTestId("plan-pane")).toBeVisible();
		await page.getByTestId("plan-review-comments").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "resource");
		await expect(page.getByTestId("changes-review").getByText("RISK: no date.")).toBeVisible();
	});
});

test("the chat menu shows how full the context is without a row that leads nowhere", async ({
	page,
}) => {
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame) || frame.method !== "session.getStats") {
				server.send(message);
				return;
			}
			const { sessionId } = frame.params as WsParams<"session.getStats">;
			const result: SessionStats = {
				sessionId,
				totalMessages: 2,
				tokens: { input: 60_000, output: 2_000, cacheRead: 0, cacheWrite: 0, total: 62_000 },
				cost: 0.42,
				contextUsage: { tokens: 62_000, contextWindow: 200_000, percent: 31 },
			};
			browser.send(JSON.stringify({ id: frame.id, ok: true, result }));
		});
	});
	seedChat("Release notes", 1);
	await openWorkspace(page);
	const menu = await openChatMenu(page);
	await expect(menu.getByTestId("chat-header-usage")).toContainText("$0.42");
	await expect(menu.getByTestId("chat-header-context")).toHaveCount(0);
});

test("a picked chat has the screen from the tap, loading, and Back gives it up", async ({
	page,
}) => {
	seedChat("Alpha", 1);
	seedChat("Beta", 100);
	const reads = await holdableMethod(page, "session.getMessages");
	await openWorkspace(page);
	await expect(title(page)).toHaveText(/Alpha|Beta/);
	const shown = (await title(page).textContent()) ?? "";
	const other = shown === "Alpha" ? "Beta" : "Alpha";
	await expect(page.getByText(`Answer about ${shown}`)).toBeVisible();

	await page.getByTestId("mobile-chip-chats").tap();
	reads.hold();
	await chatRows(page).filter({ hasText: other }).tap();
	await reads.waiting();
	await expect(title(page)).toHaveText(other);
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	await page.getByTestId("mobile-back").tap();
	await expect(screen(page)).toHaveAttribute("data-screen", "projects");
	reads.release();
	await defaultWorkspaceRow(page).locator("[data-focus-row-primary]").tap();
	await expect(title(page)).toHaveText(shown);

	await page.getByTestId("mobile-chip-chats").tap();
	await chatRows(page).filter({ hasText: other }).tap();
	await expect(title(page)).toHaveText(other);
	await expect(page.getByText(`Answer about ${other}`)).toBeVisible();

	await page.getByTestId("mobile-chip-chats").tap();
	await chatRows(page).filter({ hasText: other }).tap();
	await expect(title(page), "the chat already on screen").toHaveText(other);
});

test("New chat has the screen from the tap, without the message box of the chat before", async ({
	page,
}) => {
	seedChat("Alpha", 1);
	const starts = await holdableMethod(page, "session.create");
	await openWorkspace(page);
	await expect(title(page)).toHaveText("Alpha");
	await page.getByTestId("mobile-chip-chats").tap();
	starts.hold();
	await page.getByTestId("mobile-new-chat").tap();
	await starts.waiting();
	await expect(page.getByTestId("mobile-start-chat")).toBeDisabled();
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	starts.release();
	await expect(title(page)).toHaveText("Chat");
	await expect(page.getByTestId("chat-input")).toBeVisible();
});

test("a route to another chat, as a tapped notification opens, shows that chat over Files and Settings", async ({
	page,
}) => {
	const ids = { Alpha: seedChat("Alpha", 1), Beta: seedChat("Beta", 100) };
	await openWorkspace(page);
	const routes = new Map<string, string>();
	for (const name of ["Alpha", "Beta"] as const) {
		await page.getByTestId("mobile-chip-chats").tap();
		await chatRows(page).filter({ hasText: name }).tap();
		await expect(title(page)).toHaveText(name);
		await expect(page).toHaveURL(new RegExp(`/chats/${ids[name]}$`));
		routes.set(name, new URL(page.url()).hash);
	}
	const follow = (name: string) =>
		page.evaluate((hash) => {
			location.hash = hash;
		}, routes.get(name) ?? "");

	await page.getByTestId("mobile-chip-files").tap();
	await expect(title(page)).toHaveText("Files");
	await follow("Alpha");
	await expect.poll(() => new URL(page.url()).hash).toBe(routes.get("Alpha"));
	await expect(title(page)).toHaveText("Alpha");

	await page.getByTestId("mobile-tab-settings").tap();
	await expect(page.getByTestId("settings-dialog")).toBeVisible();
	await follow("Beta");
	await expect(page.getByTestId("settings-dialog")).toHaveCount(0);
	await expect(title(page)).toHaveText("Beta");
});

test("a route to a chat still loading never shows the message box of the chat before", async ({
	page,
}) => {
	const ids = { Alpha: seedChat("Alpha", 1), Beta: seedChat("Beta", 100) };
	const reads = await holdableMethod(page, "session.getMessages");
	await openWorkspace(page);
	await expect(page).toHaveURL(/\/chats\/[^/]+$/);
	const shown = (await title(page).textContent()) === "Alpha" ? "Alpha" : "Beta";
	const other = shown === "Alpha" ? "Beta" : "Alpha";
	await expect(page.getByTestId("chat-input")).toBeVisible();

	reads.hold();
	await page.evaluate((id) => {
		location.hash = location.hash.replace(/[^/]+$/, id);
	}, ids[other]);
	await reads.waiting();
	await expect(title(page)).toContainText(other);
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	reads.release();
	await expect(page.getByText(`Answer about ${other}`)).toBeVisible();
	await expect(page.getByTestId("chat-input")).toBeVisible();
	await expect(title(page)).toContainText(other);
});

test("a link that pairs another workspace with an open chat's id never shows that chat there", async ({
	page,
}) => {
	const id = seedChat("Alpha", 1);
	const lists = await holdableMethod(page, "session.list");
	await openWorkspace(page);
	await expect(page.getByText("Answer about Alpha")).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/chats/${id}$`));
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const [project] = await wire.request("project.list", {});
		if (!project) throw new Error("missing fixture project");
		const other = await wire.request("workspace.create", { projectId: project.id });
		lists.hold();
		await page.evaluate((workspaceId) => {
			location.hash = location.hash.replace(/[^/]+(\/chats\/[^/]+)$/, `${workspaceId}$1`);
		}, other.id);
		await lists.waiting();
		await expect(page.getByTestId("mobile-subtitle")).toContainText(other.name);
		const nothingOfAlpha = async () => {
			await expect(page.getByText("Answer about Alpha")).toHaveCount(0);
			await expect(page.getByTestId("chat-input")).toHaveCount(0);
		};
		await nothingOfAlpha();
		await expect(title(page)).toHaveText("Chat");
		for (const tool of ["plan", "resources"]) {
			await page.getByTestId(`mobile-chip-${tool}`).tap();
			await expect(screen(page)).toHaveAttribute("data-screen", "tool");
			await expect(screen(page).locator('[aria-busy="true"]')).toHaveCount(1);
			await page.getByTestId("mobile-back").tap();
		}
		await nothingOfAlpha();
		lists.release();
		await expect(page).toHaveURL(new RegExp(`${other.id}$`));
		await nothingOfAlpha();
	} finally {
		wire.close();
	}
});

/** Opens a workspace of three chats on one of them; the other two are named and routed to by `follow`. */
async function openAmongThree(page: Page) {
	const ids = new Map(["Alpha", "Beta", "Gamma"].map((name, at) => [name, seedChat(name, at)]));
	await openWorkspace(page);
	await expect(page).toHaveURL(/\/chats\/[^/]+$/);
	await expect(page.getByTestId("chat-input")).toBeVisible();
	const shown = (await title(page).textContent()) ?? "";
	const [first = "", second = ""] = [...ids.keys()].filter((name) => name !== shown);
	const chats = new URL(page.url()).hash.replace(/[^/]+$/, "");
	const follow = (name: string) =>
		page.evaluate(
			(hash) => {
				location.hash = hash;
			},
			`${chats}${ids.get(name) ?? name}`,
		);
	return { ids, shown, first, second, follow };
}

test("a chat picked while a route's chat still loads never shows the message box of the chat before", async ({
	page,
}) => {
	const reads = await holdableMethod(page, "session.getMessages");
	const { first, second, follow } = await openAmongThree(page);
	reads.hold();
	await follow(first);
	await reads.waiting();
	await page.getByTestId("mobile-chip-chats").tap();
	await chatRows(page).filter({ hasText: second }).tap();
	await expect(title(page)).toHaveText(second);
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	reads.release();
	await expect(page.getByText(`Answer about ${second}`)).toBeVisible();
	await expect(title(page)).toHaveText(second);
});

test("a route to a chat that is gone says so instead of showing the chat before", async ({
	page,
}) => {
	const { shown, follow } = await openAmongThree(page);
	await page.getByTestId("mobile-chip-chats").tap();
	await follow("no-such-chat");
	await expect(screen(page).getByRole("button", { name: "Retry" })).toBeVisible();
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	await page.getByTestId("mobile-chip-chats").tap();
	await chatRows(page).filter({ hasText: shown }).tap();
	await expect(title(page)).toHaveText(shown);
	await expect(page.getByTestId("chat-input")).toBeVisible();
});

test("a file opened while a link's chat loads never shows the message box of the chat before", async ({
	page,
}) => {
	const reads = await holdableMethod(page, "session.list", "session.getMessages", "fs.readFile");
	const { shown, first, follow } = await openAmongThree(page);
	for (const name of [first, shown]) {
		await page.getByTestId("mobile-chip-chats").tap();
		await chatRows(page).filter({ hasText: name }).tap();
		await expect(title(page)).toHaveText(name);
		await expect(page.getByTestId("chat-input")).toBeVisible();
	}
	reads.hold();
	await follow(first);
	await reads.waiting();
	await page.getByTestId("mobile-chip-files").tap();
	const boxes = await page.evaluateHandle(() => {
		const seen = { count: 0 };
		new MutationObserver(() => {
			if (document.querySelector('[data-testid="chat-input"]')) seen.count += 1;
		}).observe(document.body, { childList: true, subtree: true });
		return seen;
	});
	await screen(page).getByText("notes.txt", { exact: true }).tap();
	await page.waitForTimeout(500);
	await expect(page.getByTestId("chat-input")).toHaveCount(0);
	reads.release();
	await expect(screen(page)).toHaveAttribute("data-screen", "resource");
	expect(await boxes.evaluate((seen) => seen.count)).toBe(0);
});

test("a chat deleted while it loads says so and offers no Retry", async ({ page }) => {
	const reads = await holdableMethod(page, "session.getMessages");
	const { ids, first, follow } = await openAmongThree(page);
	reads.hold();
	await follow(first);
	await reads.waiting();
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		const workspaceId = /\/workspaces\/([^/]+)/.exec(new URL(page.url()).hash)?.[1] ?? "";
		await wire.request("session.delete", { workspaceId, sessionId: ids.get(first) ?? "" });
	} finally {
		wire.close();
	}
	await expect(screen(page).getByText("This chat was deleted.")).toBeVisible();
	await expect(screen(page).getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("a route's chat loads above an open file, and opens once it is read", async ({ page }) => {
	const reads = await holdableMethod(page, "session.getMessages");
	const { first, follow } = await openAmongThree(page);
	await page.getByTestId("mobile-chip-files").tap();
	await page.getByTestId("mobile-screen").getByText("notes.txt", { exact: true }).tap();
	await expect(screen(page)).toHaveAttribute("data-screen", "resource");
	reads.hold();
	await follow(first);
	await reads.waiting();
	await expect(screen(page)).toHaveAttribute("data-screen", "chat");
	await expect(title(page)).toHaveText(first);
	await expect(screen(page).getByRole("button", { name: "Retry" })).toBeVisible({
		timeout: 10_000,
	});
	reads.release();
	await expect(page.getByText(`Answer about ${first}`)).toBeVisible();
	await expect(page.getByTestId("chat-input")).toBeVisible();
});

for (const method of ["session.getMessages", "session.list"] as const) {
	test(`Retry opens the chat a route names after its first ${method} failed`, async ({ page }) => {
		const ids = { Alpha: seedChat("Alpha", 1), Beta: seedChat("Beta", 100) };
		let failing = false;
		await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
			const server = browser.connectToServer();
			browser.onMessage((message) => {
				const frame = JSON.parse(message.toString()) as WsClientMessage;
				if (failing && "method" in frame && frame.method === method) {
					failing = false;
					browser.send(JSON.stringify({ id: frame.id, ok: false, error: "read failed" }));
				} else server.send(message);
			});
		});
		await openWorkspace(page);
		await expect(page).toHaveURL(/\/chats\/[^/]+$/);
		const other = (await title(page).textContent()) === "Alpha" ? "Beta" : "Alpha";
		failing = true;
		await page.evaluate((id) => {
			location.hash = location.hash.replace(/[^/]+$/, id);
		}, ids[other]);
		const retry = screen(page).getByRole("button", { name: "Retry" });
		await expect(retry).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("chat-input")).toHaveCount(0);
		await retry.tap();
		await expect(page.getByText(`Answer about ${other}`)).toBeVisible();
		await expect(page.getByTestId("chat-input")).toBeVisible();
		await expect(retry).toHaveCount(0);
	});
}

test("a suggestion leaves the warning on a returned message that may have run", async ({
	page,
}) => {
	const { path } = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Suggested",
		messages: [
			{ role: "user", text: "Fix it", timestamp: BASE_TS },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "suggest-phone",
						name: "suggest_next_steps",
						arguments: { suggestions: ["Open a PR"] },
					},
				],
				stopReason: "toolUse",
				timestamp: BASE_TS + 1_000,
			},
			{
				role: "toolResult",
				toolCallId: "suggest-phone",
				toolName: "suggest_next_steps",
				content: [{ type: "text", text: "Saved." }],
				details: { suggestions: ["Open a PR"] },
				isError: false,
				timestamp: BASE_TS + 2_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "Fixed it." }],
				stopReason: "stop",
				timestamp: BASE_TS + 3_000,
			},
		],
	});
	seeded.push(path);
	const sent: string[] = [];
	let dropConnection = () => {};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		dropConnection = () => void browser.close();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.prompt") {
				sent.push((frame.params as WsParams<"session.prompt">).text);
				const reply =
					sent.length === 1
						? { ok: false, error: "check the chat", errorCode: "SEND_ALREADY_RECEIVED" }
						: { ok: true, result: { ok: true } };
				browser.send(JSON.stringify({ id: frame.id, ...reply }));
			} else server.send(message);
		});
	});
	await openWorkspace(page);
	const input = page.getByTestId("chat-input");
	const warning = page.getByTestId("send-unconfirmed");
	await input.fill("deploy");
	await page.getByTestId("chat-send").tap();
	await expect(warning).toBeVisible();
	await expect(input).toHaveValue("deploy");

	dropConnection();
	await page.getByTestId("composer-suggestion").filter({ hasText: "Open a PR" }).tap();
	await expect.poll(() => sent).toEqual(["deploy", "Open a PR"]);
	await expect(input).toHaveValue(/deploy/);
	await expect(warning).toBeVisible();
});

test("a message refused after the connection came back returns to the message box with the reason", async ({
	page,
}) => {
	seedChat("Alpha", 1);
	let connections = 0;
	let dropConnection = () => {};
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		connections += 1;
		const server = browser.connectToServer();
		dropConnection = () => void browser.close();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if (!("method" in frame) || frame.method !== "session.prompt") server.send(message);
			else if (connections === 1) dropConnection();
			else browser.send(JSON.stringify({ id: frame.id, ok: false, error: "The chat is gone" }));
		});
	});
	await openWorkspace(page);
	const input = page.getByTestId("chat-input");
	await input.fill("deploy");
	await page.getByTestId("chat-send").tap();
	const notice = page.getByTestId("send-undelivered");
	await expect(notice).toContainText("The chat is gone");
	await expect(input).toHaveValue("deploy");
	await expect(page.getByTestId("connection-status")).toHaveCount(0);
	await expect(page.getByTestId("user-message-body").filter({ hasText: "deploy" })).toHaveCount(0);
	await expect(notice).toBeVisible();
	await notice.getByTestId("send-unconfirmed-dismiss").tap();
	await expect(notice).toHaveCount(0);
	await expect(input).toHaveValue("deploy");
});

test("a warning that comes back while a file uploads stays with the message it came with", async ({
	page,
}) => {
	seedChat("Alpha", 1);
	const refusals: (() => void)[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const server = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as WsClientMessage;
			if ("method" in frame && frame.method === "session.prompt") {
				const reply =
					refusals.length === 0
						? { ok: false, error: "check the chat", errorCode: "SEND_ALREADY_RECEIVED" }
						: { ok: true, result: { ok: true } };
				refusals.push(() => browser.send(JSON.stringify({ id: frame.id, ...reply })));
			} else server.send(message);
		});
	});
	const upload = Promise.withResolvers<void>();
	const uploading = Promise.withResolvers<void>();
	await page.route("**/attachments/**", async (route) => {
		uploading.resolve();
		await upload.promise;
		await route.continue();
	});
	await openWorkspace(page);
	const input = page.getByTestId("chat-input");
	const warning = page.getByTestId("send-unconfirmed");
	await input.fill("deploy");
	await page.getByTestId("chat-send").tap();
	await expect.poll(() => refusals.length).toBe(1);
	await page
		.getByTestId("composer-attach-input")
		.setInputFiles([{ name: "a.bin", mimeType: "application/zip", buffer: Buffer.from("zip") }]);
	await input.fill("next");
	await page.getByTestId("chat-send").tap();
	await uploading.promise;
	refusals[0]?.();
	await expect(warning).toBeVisible();
	upload.resolve();
	await expect.poll(() => refusals.length).toBe(2);
	await expect(input).toHaveValue("deploy");
	await expect(warning).toBeVisible();
	await warning.getByTestId("send-unconfirmed-dismiss").tap();
	await expect(warning).toHaveCount(0);
});

test("going back from a file returns to Files over the same chat", async ({ page }) => {
	seedChat("Alpha", 1);
	seedChat("Beta", 100);
	await openWorkspace(page);
	for (const name of ["Beta", "Alpha"]) {
		await page.getByTestId("mobile-chip-chats").tap();
		await chatRows(page).filter({ hasText: name }).tap();
		await expect(title(page)).toHaveText(name);
	}
	for (const back of [() => page.getByTestId("mobile-back").tap(), () => page.goBack()]) {
		await page.getByTestId("mobile-chip-files").tap();
		await page.getByTestId("mobile-screen").getByText("notes.txt", { exact: true }).tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "resource");
		await back();
		await expect(title(page)).toHaveText("Files");
		await page.getByTestId("mobile-back").tap();
		await expect(title(page)).toHaveText("Alpha");
	}
});

test("a new chat opened from a chat scrolled up starts at its end, without a Latest button", async ({
	page,
}) => {
	seedChat("Long chat", 1, "One more line.\n\n".repeat(120));
	await openWorkspace(page);
	const latest = page.getByTestId("scroll-to-bottom");
	const scroll = page.getByTestId("chat-scroll");
	await expect(scroll.getByText("One more line.").first()).toBeAttached();
	await expect(async () => {
		await scroll.hover();
		await page.mouse.wheel(0, -1_500);
		await expect(latest).toBeVisible({ timeout: 1_000 });
	}).toPass();
	await page.getByTestId("mobile-new-chat").tap();
	await expect(title(page)).toHaveText("Chat");
	await expect(latest).toHaveCount(0);
});

test("in a chat without a project the files-changed chip lists the files and a file opens itself", async ({
	page,
}) => {
	const methods: string[] = [];
	page.on("websocket", (socket) =>
		socket.on("framesent", ({ payload }) => {
			const { method, params } = JSON.parse(payload.toString());
			methods.push(`${method} ${params?.workspaceId ?? ""}`);
		}),
	);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const { workspace, sessionId } = await wire.request("chat.create", {});
	try {
		await wire.request("session.dispose", { sessionId });
		writeFileSync(join(workspace.worktreePath, "groceries.txt"), "milk\n");
		seedWorkspaceSession(workspace.worktreePath, {
			id: sessionId,
			name: "Groceries",
			messages: [
				{ role: "user", text: "Write the list.", timestamp: BASE_TS },
				{
					role: "assistant",
					content: [
						{
							type: "toolCall",
							id: "write-1",
							name: "write",
							arguments: { path: "groceries.txt", content: "milk\n" },
						},
					],
					stopReason: "toolUse",
					timestamp: BASE_TS + 1,
				},
				{
					role: "toolResult",
					toolCallId: "write-1",
					toolName: "write",
					content: [{ type: "text", text: "Wrote groceries.txt" }],
					isError: false,
					timestamp: BASE_TS + 2,
				},
				{ role: "assistant", text: "Written.", timestamp: BASE_TS + 3 },
			],
		});
		await page.reload();
		await page.getByTestId("chat-item").tap();
		await expect(title(page)).toHaveText("Groceries");
		await page.getByTestId("turn-divider-files").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "chat");
		await page.getByTestId("turn-divider-files-list-item").tap();
		await expect(screen(page)).toHaveAttribute("data-screen", "resource");
		await expect(title(page)).toHaveText("groceries.txt");
		await expect(screen(page).getByText("milk")).toBeVisible();
		expect(methods.filter((call) => /^(workspace\.turns|review\.get)/.test(call))).toEqual([]);
	} finally {
		wire.close();
	}
});
