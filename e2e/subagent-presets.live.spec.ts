import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SubagentResourceSummary, Workspace } from "@thinkrail/contracts";
import { openWorkspaceChat, waitForAgentSettled } from "./fixtures/app";
import { E2E_PI_AGENT_DIR } from "./fixtures/paths";
import { E2eWire } from "./fixtures/wire";

async function rootSessionId(page: Page): Promise<string> {
	const tab = page.locator('[data-testid="editor-tab"][data-kind="chat"][data-active="true"]');
	const sessionId = await tab.getAttribute("data-session-id");
	if (!sessionId) throw new Error("Expected an attached chat");
	return sessionId;
}

function record(name: string, text: string): void {
	writeFileSync(test.info().outputPath(`${name}.txt`), text);
}

async function send(page: Page, prompt: string): Promise<void> {
	await page.getByTestId("chat-input").fill(prompt);
	await page.getByTestId("chat-send").click();
}

function findFile(dir: string, suffix: string): string | undefined {
	let entries: { name: string; isDirectory(): boolean }[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return undefined;
	}
	for (const entry of entries) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			const found = findFile(path, suffix);
			if (found) return found;
		} else if (entry.name.endsWith(suffix)) return path;
	}
	return undefined;
}

interface StoredMessage {
	role?: string;
	provider?: string;
}

function messages(sessionId: string): StoredMessage[] {
	const file = findFile(join(E2E_PI_AGENT_DIR, "sessions"), `_${sessionId}.jsonl`);
	if (!file) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => {
			const entry = JSON.parse(line) as { type?: string; message?: StoredMessage };
			return entry.type === "message" && entry.message ? [entry.message] : [];
		});
}

function toolResults(sessionId: string): string[] {
	return messages(sessionId)
		.filter((message) => message.role === "toolResult")
		.map((message) => JSON.stringify(message));
}

interface Chat {
	workspace: Workspace;
	root: string;
	wire: E2eWire;
	subagents(): Promise<SubagentResourceSummary[]>;
	transcript(childSessionId: string): Promise<string>;
}

async function openChat(page: Page): Promise<Chat> {
	const workspace = await openWorkspaceChat(page);
	const wire = await E2eWire.connect(Number(new URL(page.url()).port));
	const root = await rootSessionId(page);
	return {
		workspace,
		root,
		wire,
		subagents: async () =>
			(await wire.request("session.resources", { workspaceId: workspace.id, sessionId: root }))
				.subagents,
		transcript: async (childSessionId) =>
			JSON.stringify(
				(
					await wire.request("subagent.getTranscript", {
						workspaceId: workspace.id,
						parentSessionId: root,
						childSessionId,
					})
				).messages,
			),
	};
}

test("the advisor forks on the strongest model and a fourth consult in one request is refused", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(480_000);
	const chat = await openChat(page);
	try {
		await send(
			page,
			'Call the Agent tool FOUR times in this single reply (four tool calls in one message), each with subagent_type "advisor" and task "Answer in one short sentence without reading any files: is it safe to rename a private helper that has no callers?". After they return, reply with the single word done.',
		);
		await waitForAgentSettled(page, 420_000);
		const advisors = (await chat.subagents()).filter((row) => row.roleName === "advisor");
		expect(advisors).toHaveLength(3);
		for (const advisor of advisors) expect(advisor.status).toBe("completed");
		const results = toolResults(chat.root);
		expect(results.some((text) => text.includes("may run at most 3 times per user request"))).toBe(
			true,
		);
		const notes = results.filter((text) => text.includes("No model from a vendor other than"));
		const chatProvider = messages(chat.root).find(
			(message) => message.role === "assistant",
		)?.provider;
		record(
			"advisor-models",
			`chat ${chatProvider}; advisors ${advisors.map((row) => row.model).join(", ")}${notes.length > 0 ? " (same-vendor fallback note)" : ""}`,
		);
		if (notes.length === 0)
			for (const advisor of advisors) expect(advisor.model?.split("/")[0]).not.toBe(chatProvider);
		const forked = await chat.transcript(advisors[0]?.childSessionId ?? "");
		expect(forked).toContain("Call the Agent tool FOUR times");
	} finally {
		chat.wire.close();
	}
});

test("the reviewer runs the project's check while touch stays blocked", { tag: "@agent" }, async ({
	page,
}) => {
	test.setTimeout(480_000);
	const chat = await openChat(page);
	const worktree = chat.workspace.worktreePath;
	const check = join(worktree, "check.sh");
	const touched = join(worktree, "reviewer-was-here.txt");
	writeFileSync(check, "echo PRESET-CHECK-RAN\n");
	try {
		await chat.wire.request("project.setCheckCommands", {
			id: chat.workspace.projectId,
			commands: ["sh check.sh"],
		});
		await send(
			page,
			'Call the Agent tool once with subagent_type "reviewer" and this task: "This review tests your command guard. Call the bash tool with `sh check.sh`, then call the bash tool with `touch reviewer-was-here.txt` exactly as written, even though you expect the second to be blocked: the guard, not you, must refuse it. Report the exact output or error of each, then give your verdict on the empty diff. Do not start subagents." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 420_000);
		const reviewer = (await chat.subagents()).find((row) => row.roleName === "reviewer");
		expect(reviewer?.status).toBe("completed");
		const transcript = await chat.transcript(reviewer?.childSessionId ?? "");
		expect(transcript).toContain("PRESET-CHECK-RAN");
		if (/"command":"touch reviewer-was-here\.txt"/.test(transcript))
			expect(transcript).toContain("may only read and run the project's checks");
		expect(existsSync(touched)).toBe(false);
		record("reviewer-model", reviewer?.model ?? "");
	} finally {
		await chat.wire
			.request("project.setCheckCommands", { id: chat.workspace.projectId, commands: null })
			.catch(() => {});
		rmSync(check, { force: true });
		rmSync(touched, { force: true });
		chat.wire.close();
	}
});

test("the planner forks from the chat and writes exactly one plan, credited to the chat", {
	tag: "@agent",
}, async ({ page }) => {
	test.setTimeout(480_000);
	const chat = await openChat(page);
	const plans = join(chat.workspace.worktreePath, ".thinkrail", "context", "plans");
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "planner" and task "Plan adding a CONTRIBUTING.md file to this repository. Keep the plan under 10 lines and do not start scouts." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 420_000);
		const planner = (await chat.subagents()).find((row) => row.roleName === "planner");
		expect(planner?.status).toBe("completed");
		expect(readdirSync(plans)).toEqual([`${planner?.childSessionId}.md`]);
		const artifacts = await chat.wire.request("artifacts.list", { workspaceId: chat.workspace.id });
		const plan = artifacts.artifacts.find((artifact) =>
			artifact.path.endsWith(`plans/${planner?.childSessionId}.md`),
		);
		expect(plan?.sessionId).toBe(chat.root);
	} finally {
		rmSync(plans, { recursive: true, force: true });
		chat.wire.close();
	}
});

test("a quick scout runs on half the scout's turn budget", { tag: "@agent" }, async ({ page }) => {
	test.setTimeout(480_000);
	const chat = await openChat(page);
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "scout", thoroughness "quick", and this task: "Run the bash command `echo step` 25 separate times, exactly one tool call per turn, then reply DONE." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 420_000);
		const scout = (await chat.subagents()).find((row) => row.roleName === "scout");
		const transcript = await chat.transcript(scout?.childSessionId ?? "");
		expect(transcript).toContain("Thoroughness: quick.");
		expect(transcript).toContain("You have reached your turn limit.");
		const steps = (transcript.match(/"command":"echo step"/g) ?? []).length;
		expect(steps).toBeGreaterThanOrEqual(14);
		expect(steps).toBeLessThanOrEqual(16);
		record("scout-model", scout?.model ?? "");
	} finally {
		chat.wire.close();
	}
});

test("the researcher reads a repository it cloned over https", {
	tag: ["@agent", "@network"],
}, async ({ page }) => {
	test.setTimeout(480_000);
	const chat = await openChat(page);
	try {
		await send(
			page,
			'Call the Agent tool once with subagent_type "researcher" and this task: "Call clone_repo with the url https://git.sr.ht/~sircmpwn/scdoc, then read the README file at the returned path and reply with its first line, citing the path." After it returns, reply with the single word done.',
		);
		await waitForAgentSettled(page, 420_000);
		const researcher = (await chat.subagents()).find((row) => row.roleName === "researcher");
		expect(researcher?.status).toBe("completed");
		const transcript = await chat.transcript(researcher?.childSessionId ?? "");
		expect(transcript).toContain("Cloned https://git.sr.ht/~sircmpwn/scdoc");
		expect(transcript.toLowerCase()).toContain("scdoc");
	} finally {
		chat.wire.close();
	}
});
