import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type WebSocketRoute } from "@playwright/test";
import type { SessionStateRecord } from "@thinkrail/contracts";
import { enterDefaultWorkspace, openFixtureProject } from "./fixtures/app";
import { E2E_FIXTURE_REPO } from "./fixtures/paths";
import { seedWorkspaceSession } from "./fixtures/sessions";

const BASE_TS = 1_700_900_000_000;

test("rewind opens an editable fork without changing the original chat or worktree", async ({
	page,
}) => {
	await openFixtureProject(page);
	const cwd = realpathSync(E2E_FIXTURE_REPO);
	const source = seedWorkspaceSession(cwd, {
		name: "Original rewind chat",
		messages: [
			{ role: "user", text: "Read the initial plan", timestamp: BASE_TS },
			{ role: "assistant", text: "Initial plan read", timestamp: BASE_TS + 1000 },
			{ role: "user", text: "Try a different approach", timestamp: BASE_TS + 2000 },
			{ role: "assistant", text: "Second approach applied", timestamp: BASE_TS + 3000 },
		],
	});
	const sentinel = join(cwd, "rewind-local.txt");
	writeFileSync(sentinel, "Uncommitted work to keep\n");
	await enterDefaultWorkspace(page);
	await expect(page.getByText("Second approach applied")).toBeVisible();
	const original = readFileSync(source.path, "utf8");

	const input = page.getByTestId("chat-input");
	await input.fill("/rewind");
	await input.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Rewind conversation" });
	await expect(dialog.getByRole("button", { name: "Try a different approach" })).toBeVisible();
	await expect(dialog.getByRole("button", { name: "Open new chat" })).toBeDisabled();
	await dialog.getByRole("button", { name: "Cancel" }).click();

	const row = page.getByTestId("chat-message").filter({ hasText: "Try a different approach" });
	await row.hover();
	await row.getByRole("button", { name: "Rewind to here…" }).click();
	await expect(dialog.getByRole("button", { name: "Try a different approach" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await dialog.getByRole("button", { name: "Open new chat" }).click();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(2);
	await expect(input).toHaveValue("Try a different approach");
	await expect(page.getByText("Initial plan read")).toBeVisible();
	await expect(page.getByText("Second approach applied")).toHaveCount(0);
	await expect(
		page.getByTestId("chat-message").filter({ hasText: "Try a different approach" }),
	).toHaveCount(0);
	expect(readFileSync(source.path, "utf8")).toBe(original);
	expect(readFileSync(sentinel, "utf8")).toBe("Uncommitted work to keep\n");
	await expect(page.getByRole("tab", { name: "Read the initial plan", exact: true })).toBeVisible();
	await page.getByRole("tab", { name: "Original rewind chat", exact: true }).click();
	await expect(page.getByText("Second approach applied")).toBeVisible();
});

test.describe("rewind on touch", () => {
	test.use({ hasTouch: true });

	test("shows the action without hover and blocks both entry points during host work", async ({
		page,
	}) => {
		let browser: WebSocketRoute | undefined;
		let record: SessionStateRecord | undefined;
		let sourceId: string;
		await page.routeWebSocket(/\/ws(\?|$)/, (route) => {
			browser = route;
			const server = route.connectToServer();
			server.onMessage((message) => {
				const frame = JSON.parse(message.toString());
				if (frame.channel === "session.state" && frame.data?.sessionId === sourceId)
					record = frame.data;
				route.send(message);
			});
		});
		await openFixtureProject(page);
		sourceId = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
			name: "Touch rewind",
			messages: [
				{ role: "user", text: "Saved touch prompt", timestamp: BASE_TS },
				{ role: "assistant", text: "Touch reply", timestamp: BASE_TS + 1000 },
			],
		}).id;
		await enterDefaultWorkspace(page);
		await expect.poll(() => record?.sessionId).toBe(sourceId);
		if (!browser || !record) throw new Error("Missing source session state");
		const setHostBusy = (
			busy: Partial<Pick<SessionStateRecord["state"], "backgroundWork" | "settleBusy">>,
		) => {
			if (!browser || !record) throw new Error("Missing source session state");
			browser.send(
				JSON.stringify({
					channel: "session.state",
					data: {
						...record,
						state: { ...record.state, ...busy },
					},
				}),
			);
		};
		const action = page.getByRole("button", { name: "Rewind to here…" });
		await expect(action).toHaveCSS("opacity", "1");
		await action.tap();
		const dialog = page.getByRole("dialog", { name: "Rewind conversation" });
		const confirm = dialog.getByRole("button", { name: "Open new chat" });
		await expect(confirm).toBeEnabled();
		setHostBusy({ backgroundWork: true });
		await expect(confirm).toBeDisabled();
		setHostBusy({ backgroundWork: false });
		await expect(confirm).toBeEnabled();
		setHostBusy({ settleBusy: true });
		await expect(confirm).toBeDisabled();
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(action).toHaveCount(0);
		const input = page.getByTestId("chat-input");
		await input.fill("/rewind");
		await input.press("Enter");
		await expect(page.getByText("Wait for this chat to finish before rewinding.")).toBeVisible();
		await expect(dialog).toHaveCount(0);
		setHostBusy({ backgroundWork: false });
		await expect(action).toHaveCSS("opacity", "1");
	});
});

test("rewind retries opening the same fork and preserves historical skill instructions", async ({
	page,
}) => {
	let sourceId: string;
	let rewinds = 0;
	const forkReads: string[] = [];
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const host = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as {
				id?: string;
				method?: string;
				params?: { sessionId?: string };
			};
			if (frame.method === "session.rewind") rewinds++;
			const sessionId = frame.params?.sessionId;
			if (
				rewinds &&
				frame.method === "session.getMessages" &&
				sessionId &&
				sessionId !== sourceId
			) {
				forkReads.push(sessionId);
				if (forkReads.length === 1) {
					browser.send(
						JSON.stringify({ id: frame.id, ok: false, error: "transcript read failed" }),
					);
					return;
				}
			}
			host.send(message);
		});
		host.onMessage((message) => browser.send(message));
	});
	await openFixtureProject(page);
	const savedPrompt = [
		'<skill name="removed-review" location="/missing/SKILL.md">',
		"References are relative to /missing.",
		"",
		"Inspect the original diff.",
		"</skill>",
		"",
		"Review the changes in SPEC.md.",
	].join("\n");
	sourceId = seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Saved review",
		messages: [
			{ role: "user", text: savedPrompt, timestamp: BASE_TS },
			{ role: "assistant", text: "Review complete", timestamp: BASE_TS + 1000 },
		],
	}).id;
	await enterDefaultWorkspace(page);
	await expect(page.getByText("Review complete")).toBeVisible();
	const input = page.getByTestId("chat-input");
	await input.fill("/rewind");
	await input.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Rewind conversation" });
	const point = dialog.getByRole("button", { name: /Prompt 1/ });
	await point.click();
	await dialog.getByRole("button", { name: "Open new chat" }).click();
	await expect(dialog.getByRole("alert")).toContainText("The new chat was created");
	await expect(point).toBeDisabled();
	await expect(page.locator('[data-testid="editor-tab"][data-kind="chat"]')).toHaveCount(1);
	await dialog.getByRole("button", { name: "Retry opening chat" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(input).toHaveValue(savedPrompt);
	expect(rewinds).toBe(1);
	expect(forkReads).toHaveLength(2);
	expect(forkReads[1]).toBe(forkReads[0]);
});

test("rewind is offered on host turns, not an unmatched optimistic command", async ({ page }) => {
	const raw = "/review SPEC.md repository";
	await page.routeWebSocket(/\/ws(\?|$)/, (browser) => {
		const host = browser.connectToServer();
		browser.onMessage((message) => {
			const frame = JSON.parse(message.toString()) as {
				id?: string;
				method?: string;
				params?: { sessionId?: string; text?: string };
			};
			if (frame.method !== "session.prompt" || frame.params?.text !== raw) {
				host.send(message);
				return;
			}
			browser.send(
				JSON.stringify({
					channel: "pi.event",
					data: {
						sessionId: frame.params.sessionId,
						event: {
							type: "message_start",
							message: {
								role: "user",
								content: "Review SPEC.md for repository changes.",
								timestamp: BASE_TS + 2_000,
							},
						},
					},
				}),
			);
			browser.send(JSON.stringify({ id: frame.id, ok: true, result: { ok: true } }));
		});
		host.onMessage((message) => browser.send(message));
	});
	await openFixtureProject(page);
	seedWorkspaceSession(realpathSync(E2E_FIXTURE_REPO), {
		name: "Template shortcut chat",
		messages: [
			{ role: "user", text: "Saved text", timestamp: BASE_TS },
			{ role: "assistant", text: "Done", timestamp: BASE_TS + 1_000 },
		],
	});
	await enterDefaultWorkspace(page);
	const input = page.getByTestId("chat-input");
	await input.fill(raw);
	await input.press("Enter");
	const messages = page.getByTestId("chat-message");
	const expanded = messages.filter({ hasText: "Review SPEC.md for repository changes." });
	await expect(expanded.getByRole("button", { name: "Rewind to here…" })).toBeAttached();
	const optimistic = messages.filter({ hasText: raw });
	await expect(optimistic).toBeVisible();
	await expect(optimistic.getByRole("button", { name: "Rewind to here…" })).toHaveCount(0);
});
