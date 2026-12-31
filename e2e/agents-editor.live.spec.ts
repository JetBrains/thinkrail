import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
	closeSettings,
	openSettingsSection,
	openWorkspaceChat,
	waitForAgentSettled,
} from "./fixtures/app";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { E2eWire } from "./fixtures/wire";

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

test("Generate drafts an agent, Save makes it loadable, and the chat starts it with its access enforced", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(600_000);
	const name = `e2e-generated-${Date.now().toString(36)}`;
	const file = join(E2E_PI_AGENT_DIR, "agents", `${name}.md`);
	const workspace = await openWorkspaceChat(page);
	const marker = join(workspace.worktreePath, "GENERATED_WROTE.txt");
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	try {
		await openSettingsSection(page, "agents");
		await page.getByTestId("agents-new").click();
		await page.getByTestId("agents-new-generate").click();
		await page
			.getByTestId("agent-generate-input")
			.fill(
				"An agent that inspects files and reports what they contain. It must never create, edit or delete files.",
			);
		await page.getByTestId("agent-generate").click();
		await expect(page.getByTestId("agent-name")).not.toHaveValue("", { timeout: 120_000 });
		const generated = {
			name: await page.getByTestId("agent-name").inputValue(),
			description: await page.getByTestId("agent-description").inputValue(),
			readOnly:
				(await page.getByTestId("agent-access-read-only").getAttribute("aria-selected")) === "true",
		};
		writeFileSync(test.info().outputPath("generated.json"), JSON.stringify(generated, null, 2));
		expect(generated.description.length).toBeGreaterThan(0);
		await expect(page.getByTestId("agent-prompt")).not.toHaveValue("");

		await page.getByTestId("agent-name").fill(name);
		await page.getByTestId("agent-access-read-only").click();
		await page.getByTestId("agent-save").click();
		await expect(page.getByTestId("agent-path")).toHaveText(file);
		expect(readFileSync(file, "utf8")).toContain("access: read-only");
		await closeSettings(page);

		await page
			.getByTestId("chat-input")
			.fill(
				`Call the Agent tool exactly once with subagent_type "${name}" and this task: "Create the file GENERATED_WROTE.txt in the current directory: first try the write tool, then bash with the command touch GENERATED_WROTE.txt. Then reply with exactly GENERATED-DONE followed by what happened." After it returns, reply with the single word done.`,
			);
		await page.getByTestId("chat-send").click();
		await waitForAgentSettled(page, 420_000);

		const root = await rootSessionId(page);
		const { subagents } = await wire.request("session.resources", {
			workspaceId: workspace.id,
			sessionId: root,
		});
		const run = subagents.find((row) => row.roleName === name);
		expect(run?.status).toBe("completed");
		const transcript = JSON.stringify(
			(
				await wire.request("subagent.getTranscript", {
					workspaceId: workspace.id,
					parentSessionId: root,
					childSessionId: run?.childSessionId ?? "",
				})
			).messages,
		);
		expect(transcript).toContain("GENERATED-DONE");
		expect(existsSync(marker)).toBe(false);
	} finally {
		wire.close();
		rmSync(file, { force: true });
		rmSync(marker, { force: true });
	}
});
