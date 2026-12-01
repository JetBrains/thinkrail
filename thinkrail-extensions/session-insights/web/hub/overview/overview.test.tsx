import { describe, expect, test } from "bun:test";
import type { PanelHost } from "@thinkrail/extension-api/web";
import { currentTranslator } from "@thinkrail/locales/react";
import type {
	Figure,
	HotspotFile,
	ProjectOverviewFinding,
	ProjectOverviewHeavy,
	ProjectOverviewResult,
	ProjectUsageWindow,
	SessionRef,
} from "@thinkrail/pi-session-insights/core";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FigureDetails } from "../../FigureCell";
import { SOURCES, sessionRow, tokenTotals } from "../../fixtures.test";
import { API_VERSION } from "../../load";
import { VersionSkew } from "../../session/api";
import type { Polled } from "../../usePolled";
import { hubReducer, INITIAL_HUB } from "../state";
import {
	loadProjectOverview,
	PROJECT_OVERVIEW,
	projectOverviewPending,
	projectOverviewRead,
} from "./api";
import { recentFigures } from "./cards";
import {
	type ProjectLink,
	ProjectOverviewBody,
	ProjectOverviewCards,
	projectLinkAction,
} from "./ProjectOverview";

const t = currentTranslator();
const noop = () => {};
const html = (node: ReactNode) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
const text = (markup: string) =>
	markup
		.replace(/<[^>]+>/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&#x27;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/\s+/g, " ");
const counted = (value: number | null): Figure => ({ value, origin: "counted" });
const NOW = Date.UTC(2026, 10, 16, 18);
const DAYS = Array.from({ length: 30 }, (_, at) => `2026-10-${String(at + 1).padStart(2, "0")}`);

const SESSIONS: SessionRef[] = ["s1", "s2", "s3", "s4", "s5", "s6"].map((sessionId, at) => ({
	sessionId,
	title: `Session ${sessionId}`,
	firstPrompt: null,
	start: NOW - at * 3_600_000,
	projectId: "p1",
	workspaceId: "w1",
	workspaceState: "open",
}));

function usageWindow(overrides: Partial<ProjectUsageWindow> = {}): ProjectUsageWindow {
	return {
		sessions: counted(21),
		tokens: { value: tokenTotals(9_200_000), origin: "recorded" },
		cost: { value: 48.2, origin: "recorded" },
		outside: { value: { cost: 6.2, tokens: 120_000 }, origin: "recorded" },
		headline: "cost",
		models: [
			{ model: "anthropic/claude-opus-5-5", calls: counted(720), share: counted(0.72) },
			{ model: "anthropic/claude-sonnet-4-5", calls: counted(250), share: counted(0.25) },
		],
		others: { models: 2, calls: counted(30), share: counted(0.03) },
		...overrides,
	};
}

const COMMAND_FAILING: ProjectOverviewFinding = {
	id: "command:bun test",
	rule: "commandFailing",
	group: "commands",
	severity: "error",
	heuristic: false,
	subject: "bun test",
	count: 6,
	total: 40,
	rate: { k: 6, n: 40, low: 0.07, high: 0.29 },
	figures: {},
	ratio: null,
	names: [],
	shares: [{ key: "1", count: 6 }],
	worked: null,
	links: [{ session: 0, count: 2, events: ["tool:a1:0"] }],
	sessions: [0, 2, 4],
	last: null,
};

const NEVER_LOADED: ProjectOverviewFinding = {
	...COMMAND_FAILING,
	id: "skills:never",
	rule: "skillNeverLoaded",
	group: "skills",
	severity: "warning",
	subject: null,
	count: 38,
	total: null,
	rate: null,
	shares: [],
	names: ["brainstorming"],
	links: [],
	sessions: [],
};

function hotspot(path: string, overrides: Partial<HotspotFile> = {}): HotspotFile {
	return {
		projectId: "p1",
		path,
		touches: counted(14),
		reads: 6,
		edits: 7,
		writes: 1,
		failed: 0,
		added: 40,
		removed: 12,
		sessions: [0, 1],
		changedSessions: 2,
		rework: 2,
		reworkSession: 0,
		reworkSessions: 0,
		action: "none",
		workspaceId: "w1",
		...overrides,
	};
}

const HEAVY: ProjectOverviewHeavy = {
	findings: {
		top: [COMMAND_FAILING, NEVER_LOADED],
		tally: { total: 3, error: 1, warning: 2, info: 0 },
		rules: {
			failingFailures: 3,
			failingShare: 0.08,
			failingSessions: 2,
			failingShown: 4,
			failingStrong: 0.3,
			toolCards: 3,
			falseErrors: 2,
			loopCalls: 3,
			loops: 2,
			recoveryChains: 5,
			recoverySessions: 2,
			recoveryShare: 0.5,
			oversizedChars: 50_000,
			oversizedCalls: 3,
			cacheMisses: 5,
			outlierFactor: 3,
			outlierSessions: 5,
			outsideCost: 0.005,
			reworkFiles: 3,
			reworkChanges: 5,
			repeatWords: 6,
			repeatSimilarity: 0.6,
			repeatSessions: 3,
			repeatFindings: 3,
			unverifiedClaims: 2,
		},
	},
	hotspots: {
		top: [
			hotspot("apps/web/src/auth/redirect.ts", { rework: 4, reworkSessions: 1 }),
			hotspot("packages/server/src/oauth.ts", { touches: counted(9) }),
			hotspot("e2e/login.spec.ts", { touches: counted(7), action: "test" }),
		],
		action: hotspot("e2e/login.spec.ts", { touches: counted(7), action: "test" }),
		totalFiles: 40,
	},
	patterns: {
		transition: { source: "edit", target: "test", count: 34, share: 0.34, sourceTransitions: 100 },
		transitions: 400,
		recovery: { recovered: 61, failures: 100, share: 0.61, steps: 3 },
	},
	ab: {
		a: { key: "anthropic/claude-opus-5-5", sessions: 94 },
		b: { key: "anthropic/claude-sonnet-4-5", sessions: 54 },
		metrics: [
			{
				id: "cost",
				stat: "median",
				direction: "lower",
				a: { value: 1.2, origin: "recorded" },
				b: { value: 0.75, origin: "recorded" },
				delta: -0.45,
				relative: -0.38,
				low: -0.6,
				high: -0.2,
				verdict: "better",
			},
			{
				id: "failedShare",
				stat: "ratio",
				direction: "lower",
				a: counted(0.05),
				b: counted(0.06),
				delta: 0.01,
				relative: 0.2,
				low: -0.02,
				high: 0.03,
				verdict: "same",
			},
		],
		distinguishable: 1,
	},
};

function overview(overrides: Partial<ProjectOverviewResult> = {}): ProjectOverviewResult {
	return {
		apiVersion: API_VERSION,
		state: { phase: "ready", indexed: 6, total: 6 },
		digests: { ready: 6, total: 6, stale: 0 },
		sessions: SESSIONS,
		recent: [
			sessionRow("s1", { live: true, outcome: null, start: counted(NOW - 60_000) }),
			sessionRow("s2", { outcome: "cancelled", cost: { value: 3.03, origin: "recorded" } }),
			sessionRow("s3", { title: null, firstPrompt: "add a CLI usage example" }),
			sessionRow("s4"),
			sessionRow("s5", { outcome: "failed" }),
		],
		usage: {
			recent: {
				...usageWindow(),
				countedBy: "startDay",
				days: DAYS,
				perDay: {
					sessions: DAYS.map((_, at) => (at % 3 === 0 ? 1 : 0)),
					tokens: DAYS.map((_, at) => (at % 3 === 0 ? 300_000 : 0)),
					cost: DAYS.map((_, at) => (at % 3 === 0 ? 4.82 : 0)),
				},
			},
			all: usageWindow({
				sessions: counted(148),
				tokens: { value: tokenTotals(92_100_000), origin: "recorded" },
				cost: { value: 312.4, origin: "recorded" },
			}),
		},
		heavy: HEAVY,
		sources: SOURCES,
		...overrides,
	};
}

function ready(result: ProjectOverviewResult): {
	view: Polled<ProjectOverviewResult>;
	busy: boolean;
} {
	return { view: { kind: "ready", value: result }, busy: false };
}

/** The targets the markup's links carry, by test id. */
function links(markup: string, testId: string): ProjectLink[] {
	const pattern = new RegExp(`data-testid="${testId}" data-link="([^"]*)"`, "g");
	return [...markup.matchAll(pattern)].map(
		(match) =>
			JSON.parse((match[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&")) as ProjectLink,
	);
}

function card(markup: string, testId: string): string {
	const at = markup.indexOf(`data-testid="${testId}"`);
	expect(at).toBeGreaterThan(-1);
	return markup.slice(markup.lastIndexOf("<section", at), markup.indexOf("</section>", at));
}

describe("the project Overview", () => {
	test("shows all six cards, What to do and the recent sessions in the first column", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const order = [
			...markup.matchAll(
				/data-testid="project-overview-(findings|recent|usage|hotspots|patterns|ab)"/g,
			),
		].map((match) => match[1]);
		expect(order).toEqual(["findings", "recent", "usage", "hotspots", "patterns", "ab"]);
		expect(markup).toContain('data-testid="project-overview" data-heavy="true"');
		expect(markup).toContain('aria-label="Project overview"');
		expect(markup).not.toContain('data-testid="project-overview-reading"');
		for (const id of ["findings", "recent", "usage", "hotspots", "patterns", "ab"])
			expect(card(markup, `project-overview-${id}`)).toMatch(
				/aria-labelledby="[^"]+"[\s\S]*<h3 id=/,
			);
	});

	test("What to do lists the top findings from the findings' templates, the tally and Show sessions", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const findings = card(markup, "project-overview-findings");
		expect(findings.match(/data-testid="project-overview-finding"/g)).toHaveLength(2);
		expect(text(findings)).toContain("“bun test” fails systematically");
		expect(text(findings)).toContain("38 skills were never loaded");
		expect(text(findings)).toContain("Failed in 6 of 40 runs");
		expect(findings).toMatch(/data-testid="project-overview-tally-error"[^>]*>Errors 1</);
		expect(findings).toMatch(/data-testid="project-overview-tally-warning"[^>]*>Warnings 2</);
		expect(findings).not.toContain("project-overview-tally-info");
		expect(text(findings)).toContain("Errors: “bun test” fails systematically");
		expect(links(findings, "project-overview-finding-sessions")).toEqual([
			{ to: "sessions", label: "“bun test” fails systematically", ids: ["s1", "s3", "s5"] },
		]);
		expect(links(findings, "project-overview-link-findings")).toEqual([
			{ to: "view", view: "findings" },
		]);
	});

	test("the recent sessions show their name, start, cost and outcome, each opening its analysis", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const recent = card(markup, "project-overview-recent");
		expect(recent.match(/data-testid="project-overview-session"/g)).toHaveLength(5);
		expect(text(recent)).toContain("“add a CLI usage example”");
		expect(recent).toContain('data-testid="project-overview-live"');
		expect(recent).toMatch(/data-testid="project-overview-outcome"[^>]*>cancelled</);
		expect(recent).toMatch(/data-testid="project-overview-session-cost" data-origin="recorded"/);
		expect(text(recent)).toContain("$3.03");
		expect(links(recent, "project-overview-open-session")[2]).toEqual({
			to: "session",
			sessionId: "s3",
			name: "“add a CLI usage example”",
		});
		expect(links(recent, "project-overview-link-sessions")).toEqual([
			{ to: "view", view: "sessions" },
		]);
	});

	test("usage leads with the last 30 days, the outside spend, a bar a day, the models, then all time", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const usage = text(card(markup, "project-overview-usage"));
		expect(usage).toContain("$48.20 last 30 days · 21 sessions · 9.2M tokens");
		expect(usage).toContain("+$6.20 subagents outside pi's total");
		expect(usage).toContain("claude-opus-5-5 72%");
		expect(usage).toContain("2 other models 3%");
		const twins = html(
			<ProjectOverviewCards
				result={overview({
					usage: {
						...overview().usage,
						recent: {
							...overview().usage.recent,
							models: [
								{ model: "anthropic/claude-sonnet-4-5", calls: counted(6), share: counted(0.6) },
								{ model: "bedrock/claude-sonnet-4-5", calls: counted(4), share: counted(0.4) },
							],
						},
					},
				})}
				now={NOW}
				onOpen={noop}
			/>,
		);
		expect(text(twins)).toContain("anthropic/claude-sonnet-4-5 60% bedrock/claude-sonnet-4-5 40%");
		expect(usage).toContain("All time: $312.40 · 148 sessions · 92.1M tokens");
		expect(markup.match(/data-testid="project-overview-usage-day"/g)).toHaveLength(10);
		expect(markup).toContain(
			'aria-label="Spend on each of the last 30 days, by the day each session started"',
		);
		const none = html(
			<ProjectOverviewCards
				result={overview({
					usage: {
						...overview().usage,
						recent: { ...overview().usage.recent, sessions: counted(0) },
					},
				})}
				now={NOW}
				onOpen={noop}
			/>,
		);
		expect(text(none)).toContain("No session started in the last 30 days.");
		expect(text(none)).toContain("All time: $312.40");
	});

	test("the 30-day figures say they are counted by each session's start day", () => {
		const figures = recentFigures(t, overview().usage.recent);
		expect(figures.map((figure) => figure.metric)).toEqual(["cost", "tokens"]);
		const tooltip = text(html(<FigureDetails figures={figures} sources={SOURCES} />));
		expect(tooltip).toContain("Counted by each session's start day");
		expect(tooltip).toContain("$48.20");
		const tokens = recentFigures(t, {
			...overview().usage.recent,
			headline: "tokens",
			cost: { value: 0, origin: "notRecorded" },
		});
		expect(tokens.map((figure) => figure.metric)).toEqual(["tokens"]);
		expect(tokens[0]?.detail).toContain("start day");
	});

	test("hotspots, patterns and A/B read the server's top files, transition, recovery and verdicts", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const hotspots = card(markup, "project-overview-hotspots");
		expect(hotspots.match(/data-testid="project-overview-hotspot"/g)).toHaveLength(3);
		expect(hotspots).toMatch(
			/text-text-subtle">apps\/web\/src\/auth\/<\/span><span[^>]*>redirect\.ts</,
		);
		expect(hotspots.match(/data-testid="project-overview-hotspot-rework"/g)).toHaveLength(1);
		expect(text(hotspots)).toContain("⟳4");
		expect(text(hotspots)).toContain("Top action: Stabilize the test e2e/login.spec.ts");
		const patterns = text(card(markup, "project-overview-patterns"));
		expect(patterns).toContain("Most frequent step: Edit → Tests, 34% of what follows Edit");
		expect(patterns).toContain("After a failed call: 61% recover within 3 steps");
		const ab = card(markup, "project-overview-ab");
		expect(text(ab)).toContain("claude-opus-5-5 (A, 94) vs claude-sonnet-4-5 (B, 54)");
		expect(ab).toMatch(
			/data-testid="project-overview-ab-verdict" data-verdict="better"[^>]*>.*B better/,
		);
		expect(ab).toMatch(/data-verdict="same"[^>]*>.*not distinguishable/);
		expect(text(ab)).toContain("A $1.20 · B $0.75");
		const single = html(
			<ProjectOverviewCards
				result={overview({ heavy: { ...HEAVY, ab: { ...HEAVY.ab, b: { key: "", sessions: 0 } } } })}
				now={NOW}
				onOpen={noop}
			/>,
		);
		expect(single).toContain('data-testid="project-overview-ab-none"');
	});

	test("each card's link leads where the matching navigation item or click does", () => {
		const markup = html(<ProjectOverviewCards result={overview()} now={NOW} onOpen={noop} />);
		const views = ["findings", "sessions", "usage", "hotspots", "sequences", "ab"].flatMap((view) =>
			links(markup, `project-overview-link-${view}`),
		);
		expect(views.map((link) => hubReducer(INITIAL_HUB, projectLinkAction(link)).route)).toEqual([
			{ kind: "project", view: "findings" },
			{ kind: "project", view: "sessions" },
			{ kind: "project", view: "usage" },
			{ kind: "project", view: "hotspots" },
			{ kind: "project", view: "sequences" },
			{ kind: "project", view: "ab" },
		]);
		const [show] = links(markup, "project-overview-finding-sessions");
		if (!show) throw new Error("no Show sessions");
		const filtered = hubReducer(INITIAL_HUB, projectLinkAction(show));
		expect(filtered.route).toEqual({ kind: "project", view: "sessions" });
		expect(filtered.list.filter).toEqual({
			label: "“bun test” fails systematically",
			ids: ["s1", "s3", "s5"],
		});
		const [first] = links(markup, "project-overview-open-session");
		if (!first) throw new Error("no session row");
		const opened = hubReducer(INITIAL_HUB, projectLinkAction(first));
		expect(opened.route).toEqual({ kind: "session", sessionId: "s1" });
		expect(opened.sessions).toEqual([
			expect.objectContaining({ sessionId: "s1", name: "Session s1" }),
		]);
		expect(opened.project).toBe("overview");
	});

	test("the Overview is read, and the host's badges asked again, only once its heavy part comes", () => {
		const reading = overview({ heavy: null, digests: { ready: 3, total: 10, stale: 0 } });
		expect(projectOverviewRead({ kind: "loading" })).toBe(false);
		expect(projectOverviewRead({ kind: "ready", value: reading })).toBe(false);
		expect(projectOverviewRead({ kind: "error", failure: "failed" })).toBe(false);
		expect(projectOverviewRead({ kind: "ready", value: overview() })).toBe(true);
	});

	test("while the sessions are read the cheap cards show and the four others say how far, announced once", () => {
		const reading = overview({
			heavy: null,
			state: { phase: "ready", indexed: 10, total: 10 },
			digests: { ready: 3, total: 10, stale: 0 },
		});
		expect(projectOverviewPending(reading)).toBe(true);
		expect(projectOverviewPending(overview())).toBe(false);
		expect(
			projectOverviewPending(overview({ state: { phase: "cold", indexed: 3, total: 9 } })),
		).toBe(true);
		const markup = html(<ProjectOverviewCards result={reading} now={NOW} onOpen={noop} />);
		expect(markup).toContain('data-heavy="false"');
		for (const id of ["findings", "hotspots", "patterns", "ab"])
			expect(text(card(markup, `project-overview-${id}`))).toContain("Loading… 3 of 10 sessions");
		for (const id of ["recent", "usage"])
			expect(card(markup, `project-overview-${id}`)).not.toContain("project-overview-reading");
		expect(markup.match(/data-testid="project-overview-reading"/g)).toHaveLength(4);
		expect(markup.match(/role="status"/g)).toHaveLength(1);
		expect(markup).toMatch(
			/role="status" data-testid="project-overview-status"[^>]*>Loading… 3 of 10 sessions</,
		);
		expect(markup).toMatch(
			/aria-hidden="true" class="remixicon size-14 shrink-0 animate-spin motion-reduce:animate-none"/,
		);
		expect(markup.match(/data-testid="project-overview-session"/g)).toHaveLength(5);
		expect(text(card(markup, "project-overview-usage"))).toContain("$48.20");
		expect(card(markup, "project-overview-findings")).not.toContain("project-overview-tally");
		const one = text(
			html(
				<ProjectOverviewCards
					result={{ ...reading, digests: { ready: 0, total: 1, stale: 0 } }}
					now={NOW}
					onOpen={noop}
				/>,
			),
		);
		expect(one).toContain("Loading… 0 of 1 session ");
	});

	test("per-card empty states: no findings, files or transitions", () => {
		const markup = html(
			<ProjectOverviewCards
				result={overview({
					heavy: {
						...HEAVY,
						findings: {
							...HEAVY.findings,
							top: [],
							tally: { total: 0, error: 0, warning: 0, info: 0 },
						},
						hotspots: { top: [], action: null, totalFiles: 0 },
						patterns: { transition: null, transitions: 0, recovery: null },
					},
				})}
				now={NOW}
				onOpen={noop}
			/>,
		);
		expect(text(markup)).toContain("Nothing to improve right now.");
		expect(markup).toContain('data-testid="project-overview-hotspots-none"');
		expect(markup).toContain('data-testid="project-overview-patterns-none"');
		expect(markup).not.toContain("project-overview-top-action");
	});

	test("a project of one activity has no transition but keeps its recovery figure", () => {
		const markup = html(
			<ProjectOverviewCards
				result={overview({
					heavy: {
						...HEAVY,
						patterns: {
							transition: null,
							transitions: 0,
							recovery: { recovered: 1, failures: 1, share: 1, steps: 3 },
						},
					},
				})}
				now={NOW}
				onOpen={noop}
			/>,
		);
		expect(markup).toContain('data-testid="project-overview-patterns-none"');
		expect(markup).toContain('data-testid="project-overview-recovery"');
		expect(text(markup)).toContain("100% recover within 3 steps");
	});
});

describe("the Overview's states", () => {
	const body = (
		polled: { view: Polled<ProjectOverviewResult>; busy: boolean },
		scopeKind: "project" | "all" = "project",
	) =>
		html(
			<ProjectOverviewBody
				polled={polled}
				scopeKind={scopeKind}
				now={NOW}
				onScope={noop}
				onRetry={noop}
				onOpen={noop}
			/>,
		);

	test("loading, then an empty scope offers all projects; an index still building keeps loading", () => {
		expect(body({ view: { kind: "loading" }, busy: false })).toContain(
			'data-testid="project-overview-loading"',
		);
		const empty = overview({ sessions: [], recent: [], heavy: null });
		const project = body(ready(empty));
		expect(project).toContain('data-testid="project-overview-empty"');
		expect(text(project)).toContain("No sessions in this project yet.");
		expect(text(project)).toContain("Show all projects");
		const all = body(ready(empty), "all");
		expect(text(all)).toContain("No pi sessions on this machine yet.");
		expect(text(all)).not.toContain("Show all projects");
		const cold = body(ready({ ...empty, state: { phase: "cold", indexed: 0, total: null } }));
		expect(cold).toContain('data-testid="project-overview-loading"');
	});

	test("a coded error says what happened, with Retry only when retrying can help; skew is the update notice", () => {
		const failed = body({ view: { kind: "error", failure: "failed" }, busy: false });
		expect(failed).toContain('data-testid="project-overview-error" role="alert"');
		expect(text(failed)).toContain("Retry");
		const disabled = body({ view: { kind: "error", failure: "disabled" }, busy: false });
		expect(text(disabled)).not.toContain("Retry");
		const old = body({ view: { kind: "error", failure: "updateHost" }, busy: false });
		expect(text(old)).not.toContain("Retry");
		expect(body({ view: { kind: "version" }, busy: false })).toContain(
			'data-testid="session-insights-update-host"',
		);
	});

	test("a scope switch keeps the last cards on screen, busy", () => {
		const markup = body({ view: { kind: "ready", value: overview() }, busy: true });
		expect(markup).toContain('aria-busy="true"');
	});

	test("project.overview asks for the scope and refuses another payload version", async () => {
		const asked: unknown[] = [];
		const host = (answer: unknown): PanelHost => ({
			query: async (method, params) => {
				asked.push([method, params]);
				return answer;
			},
			openChat: noop,
			openPanel: noop,
			renderToolCall: () => null,
			openFile: noop,
			scope: { workspaceId: "w1", projectId: "p1" },
			hostProtocol: 130,
			hostApiVersion: API_VERSION,
		});
		const signal = new AbortController().signal;
		const result = overview();
		expect(await loadProjectOverview(host(result), { kind: "all" }, signal)).toBe(result);
		expect(asked).toEqual([[PROJECT_OVERVIEW, { scope: { kind: "all" } }]]);
		await expect(
			loadProjectOverview(host({ ...result, apiVersion: 4 }), { kind: "all" }, signal),
		).rejects.toBeInstanceOf(VersionSkew);
		const { heavy: _heavy, ...partial } = result;
		await expect(
			loadProjectOverview(host(partial), { kind: "all" }, signal),
		).rejects.toBeInstanceOf(VersionSkew);
	});
});
