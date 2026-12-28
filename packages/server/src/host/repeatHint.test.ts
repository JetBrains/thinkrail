import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthoredFile, AuthoringTargets } from "@thinkrail/contracts";
import { initializeAnalytics, resetAnalyticsForTests, shutdownAnalytics } from "../analytics";
import { HistoryIndex } from "../history";
import { defaultSessionDirFor, writeFixtureSession } from "../history/testFixtures";
import { resetConfigCache, updateConfig } from "../settings";
import { handleRequest } from "./handlers";
import { checkRepeat } from "./repeatHint";

const DAY = 86_400_000;
const T0 = new Date(2026, 9, 5, 12).getTime();
const PR_REVIEW =
	"We need to review carefully PR. Check it, name workspace/chat related to the PR title.";
const ctx = { clientKey: "repeat-client" };

let root: string;
let agentDir: string;
let home: string;
const saved = {
	data: process.env.THINKRAIL_DATA_DIR,
	agent: process.env.PI_CODING_AGENT_DIR,
	home: process.env.HOME,
};
let sent: { event: string; properties: Record<string, unknown> }[];

function seed(count: number): void {
	for (let at = 0; at < count; at++) {
		const cwd = join(root, `repo-${at}`);
		writeFixtureSession(defaultSessionDirFor(agentDir, cwd), {
			id: `seed-${at}`,
			cwd,
			messages: [
				{
					role: "user",
					text: `${PR_REVIEW} https://github.com/acme/app/pull/${600 + at}`,
					timestamp: T0 + at * DAY,
				},
			],
		});
	}
}

const draft = `${PR_REVIEW} https://github.com/acme/app/pull/624`;
let index: HistoryIndex;
const check = async () => (await checkRepeat({ text: draft }, index)).match;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-repeat-hint-"));
	agentDir = join(root, "pi");
	home = join(root, "home");
	mkdirSync(home, { recursive: true });
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.HOME = home;
	resetConfigCache();
	index = new HistoryIndex();
	sent = [];
	initializeAnalytics({
		posthogApiKey: "phc_test",
		additionalEnabled: true,
		env: {},
		fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
			sent.push(...JSON.parse(String(init?.body)).batch);
			return new Response("{}", { status: 200 });
		}) as typeof fetch,
	});
});

afterEach(async () => {
	await shutdownAnalytics();
	resetAnalyticsForTests();
	resetConfigCache();
	rmSync(root, { recursive: true, force: true });
	for (const [key, value] of [
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_CODING_AGENT_DIR", saved.agent],
		["HOME", saved.home],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

test("history.repeat stays silent while the setting is off (its default)", async () => {
	expect(await handleRequest("history.repeat", { text: draft }, ctx)).toEqual({ match: null });
	seed(3);
	expect(await check()).toBeNull();
});

test("history.repeat matches once on; 'never' mutes it and is reported without text", async () => {
	seed(3);
	updateConfig({ repeatHints: true });
	const match = await check();
	expect(match?.sessions).toBe(3);
	expect(match?.pick).toBe("skill");
	await handleRequest("repeatHint.report", { action: "shown" }, ctx);
	await handleRequest(
		"repeatHint.report",
		{ action: "never", fingerprint: match?.fingerprint },
		ctx,
	);
	expect(await check()).toBeNull();
	const stored = readFileSync(join(root, "data", "repeat-hints.json"), "utf-8");
	expect(stored).not.toMatch(/review|workspace|github/i);
	expect(JSON.parse(stored).muted[0].shingles.length).toBeGreaterThan(0);
	await shutdownAnalytics();
	const events = sent.filter((event) => event.event === "repeat_hint");
	expect(events.map((event) => event.properties.action)).toEqual(["shown", "never"]);
	expect(JSON.stringify(events)).not.toMatch(/review|github/i);
	expect(JSON.stringify(events)).not.toContain(match?.fingerprint ?? "-");
});

test("a check counts only the chats its person may read", async () => {
	seed(4);
	updateConfig({ repeatHints: true });
	const readable = (ids: string[]) =>
		checkRepeat({ text: draft }, index, (sessionId) => ids.includes(sessionId));
	expect((await readable(["seed-0", "seed-1", "seed-2"])).match?.sessions).toBe(3);
	expect((await readable(["seed-0"])).match).toBeNull();
	const asked: string[] = [];
	const other = "Translate the release notes into Polish and keep every heading as it is now.";
	await checkRepeat({ text: other }, index, (sessionId) => asked.push(sessionId) > 0);
	expect(asked).toEqual([]);
});

test("an existing template covering the text silences the hint", async () => {
	seed(4);
	updateConfig({ repeatHints: true });
	expect(await check()).not.toBeNull();
	mkdirSync(join(agentDir, "prompts"), { recursive: true });
	writeFileSync(join(agentDir, "prompts", "review-pr.md"), `${PR_REVIEW} $1\n`);
	expect(await check()).toBeNull();
});

test("an unknown action is refused", async () => {
	await expect(handleRequest("repeatHint.report", { action: "pasted" }, ctx)).rejects.toThrow();
});

test("skill.create and rule.append write the personal targets authoring.targets names", async () => {
	const targets = (await handleRequest("authoring.targets", {}, ctx)) as AuthoringTargets;
	expect(targets.skills.personal).toBe(join(home, ".agents", "skills"));
	expect(targets.skills.project).toBeUndefined();
	expect(targets.rules.personal.path).toBe(join(agentDir, "AGENTS.md"));
	expect(targets.templates.global).toBe(join(agentDir, "prompts"));
	const skill = (await handleRequest(
		"skill.create",
		{
			scope: "personal",
			name: "review-pr",
			content: "---\nname: review-pr\ndescription: Review a PR\n---\n\nReview it.\n",
		},
		ctx,
	)) as AuthoredFile;
	expect(skill).toEqual({
		path: join(home, ".agents", "skills", "review-pr", "SKILL.md"),
		reload: "none",
	});
	const rule = (await handleRequest(
		"rule.append",
		{ scope: "personal", text: "Always run the tests." },
		ctx,
	)) as AuthoredFile;
	expect(rule.reload).toBe("none");
	expect(readFileSync(rule.path, "utf-8")).toBe("- Always run the tests.\n");
	await expect(handleRequest("rule.append", { scope: "project", text: "x" }, ctx)).rejects.toThrow(
		/workspace/,
	);
	expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
});

test("a save still answers its path when the chat it names cannot reload", async () => {
	const skill = (await handleRequest(
		"skill.create",
		{
			scope: "personal",
			name: "gone-chat",
			sessionId: "no-such-session",
			content: "---\nname: gone-chat\ndescription: Review a PR\n---\n\nReview it.\n",
		},
		ctx,
	)) as AuthoredFile;
	expect(skill).toEqual({
		path: join(home, ".agents", "skills", "gone-chat", "SKILL.md"),
		reload: "none",
	});
	const rule = (await handleRequest(
		"rule.append",
		{ scope: "personal", text: "Always run the tests.", sessionId: "no-such-session" },
		ctx,
	)) as AuthoredFile;
	expect(rule.reload).toBe("none");
	const template = (await handleRequest(
		"template.save",
		{ scope: "global", name: "gone-chat", content: "Review $1\n", sessionId: "no-such-session" },
		ctx,
	)) as { filePath: string; reload?: string };
	expect(template.filePath).toBe(join(agentDir, "prompts", "gone-chat.md"));
	expect(template.reload).toBe("none");
});

test("a check against a still-building index says so instead of answering a definitive null", async () => {
	updateConfig({ repeatHints: true });
	const cold = { sessions: async () => ({ sessions: [], state: "cold" as const }) };
	expect(await checkRepeat({ text: draft }, cold)).toEqual({ match: null, indexing: true });
	const ready = { sessions: async () => ({ sessions: [], state: "ready" as const }) };
	expect(await checkRepeat({ text: draft }, ready)).toEqual({ match: null });
});
