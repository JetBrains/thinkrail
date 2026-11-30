import "./harness";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { setIssueToolHost } from "@thinkrail/server/agent";
import { createIssueStartupPrompt } from "../../packages/server/src/issues";
import { resolveBunExecutable } from "../fixtures/executables";
import {
	attachDialog,
	captureEvents,
	endAllSessions,
	endSession,
	promptTurn,
	seedWorkspace,
	startSession,
	stopTurn,
} from "./harness";

test.afterAll(() => endAllSessions());
test.afterEach(() => setIssueToolHost(null));

test("an Issue implementation session designs, builds and revisits design in the same checkout", async () => {
	const cwd = seedWorkspace((path) => {
		writeFileSync(
			join(path, "greet.ts"),
			"export function greet(name: string): string { return 'Hello, ' + name + '!'; }\n",
		);
		writeFileSync(
			join(path, "AGENTS.md"),
			"A tiny greeting library. Keep the greet(name: string): string API. Use Bun for checks.\n",
		);
	});
	const prompt = createIssueStartupPrompt({
		reference: {
			provider: "github",
			instanceUrl: "https://github.com",
			projectId: "7",
			number: 143,
		},
		link: "https://github.com/fixture/greeting/issues/143",
		stage: "implementation",
		locale: "en",
		issue: {
			iid: 143,
			title: "Normalize greeting names",
			description:
				"Trim name whitespace and use World for an empty name. Preserve Hello, NAME! output. " +
				"These requirements and this design are approved. Implement and verify locally; no delivery requested.",
			state: "opened",
			labels: ["workflow::backlog"],
			updatedAt: "2026-11-30T00:00:00Z",
		},
		notes: [],
		repositories: [
			{ projectId: "local", workspaceId: "work", name: "greeting", path: cwd, role: "primary" },
		],
	});
	const reports: { sessionId: string; target: string | undefined }[] = [];
	setIssueToolHost({
		context: async () => prompt,
		recordSummary: async () => ({ noteId: 1 }),
		runOperation: async (sessionId, input) => {
			if (input.action || !input.report)
				throw new Error("Only fixture stage reports are supported");
			reports.push({ sessionId, target: input.workflowTarget });
			return {
				stage: input.workflowTarget === "workflow::in-progress" ? "design" : "implementation",
				workflowTarget: input.workflowTarget,
				noteId: reports.length,
			};
		},
	});
	const { sessionId } = await startSession(cwd);
	const log = captureEvents(sessionId);
	const dialog = attachDialog(sessionId, log, { fallback: "pickRecommended" });
	const deadline = setTimeout(() => void stopTurn(sessionId), 180_000);
	const greet = (name: string) =>
		execFileSync(
			resolveBunExecutable(),
			[
				"-e",
				`import { greet } from ${JSON.stringify(join(cwd, "greet.ts"))}; process.stdout.write(greet(${JSON.stringify(name)}));`,
			],
			{ encoding: "utf8" },
		);
	try {
		await promptTurn(sessionId, prompt);
		await dialog.settle();
		expect(greet(" Ada ")).toBe("Hello, Ada!");
		expect(greet("  ")).toBe("Hello, World!");
		expect(reports.map((report) => report.target)).toEqual([
			"workflow::in-progress",
			"workflow::in-review",
		]);
		const firstTexts = log.assistantTexts().join("\n");
		expect(firstTexts).toMatch(/design/i);
		expect(firstTexts).toMatch(/implement/i);
		await promptTurn(
			sessionId,
			"We found a design problem: anonymous users must be called Guest, not World. " +
				"Return to design, explain the change and handoff, then implement this approved revision. " +
				"Keep trimming and the existing API. Continue in this session and checkout; no delivery requested.",
		);
		await dialog.settle();
		expect(greet("  ")).toBe("Hello, Guest!");
		expect(greet(" Ada ")).toBe("Hello, Ada!");
		expect(reports.map((report) => report.target)).toEqual([
			"workflow::in-progress",
			"workflow::in-review",
			"workflow::in-progress",
			"workflow::in-review",
		]);
		expect(new Set(reports.map((report) => report.sessionId))).toEqual(new Set([sessionId]));
	} finally {
		clearTimeout(deadline);
		dialog.detach();
		await endSession(sessionId);
	}
});
