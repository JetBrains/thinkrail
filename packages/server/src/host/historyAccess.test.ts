import { afterAll, beforeAll, expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type {
	ChatCreateResult,
	HistorySearchResult,
	RepeatMatch,
	SearchQueryResult,
	Workspace,
} from "@thinkrail/contracts";
import { defaultSessionDirFor, writeFixtureSession } from "../history/testFixtures";
import { startGuestHost } from "./guestHost.fixture";
import { until } from "./testFixtures";

type Host = Awaited<ReturnType<typeof startGuestHost>>;

let guests: Host;
let host: Awaited<ReturnType<Host["owner"]>>;
beforeAll(async () => {
	guests = await startGuestHost();
	host = await guests.owner();
});
afterAll(() => guests.stop());

async function say(sessionId: string, text: string): Promise<void> {
	const before = guests.settled(host, sessionId);
	guests.faux.setResponses([fauxAssistantMessage(`zebra reply to ${text}`)]);
	await host.request("session.prompt", { sessionId, text });
	await until(() => guests.settled(host, sessionId) > before, "the turn to settle");
}

const texts = (result: HistorySearchResult) => result.prompts.map((hit) => hit.text).sort();

test("history.search answers and counts only the chats the principal reads", async () => {
	const project = await guests.project(host, "repo");
	const workspace = await host.request<Workspace>("workspace.create", { projectId: project.id });
	const session = () =>
		host.request<{ sessionId: string }>("session.create", { workspaceId: workspace.id });
	const mine = await session();
	const sibling = await session();
	const elsewhere = await host.request<ChatCreateResult>("chat.create", {});
	await say(mine.sessionId, "zebra mine");
	await say(sibling.sessionId, "zebra sibling one");
	await say(sibling.sessionId, "zebra sibling two");
	await say(elsewhere.sessionId, "zebra elsewhere");

	const all = { query: "zebra", scope: { kind: "all" } };
	let owned = await host.request<HistorySearchResult>("history.search", all);
	while (owned.promptTotal < 4) {
		await Bun.sleep(25);
		owned = await host.request<HistorySearchResult>("history.search", all);
	}
	expect(owned.promptTotal).toBe(4);

	const one = await guests.guest("viewer", { kind: "session", id: mine.sessionId });
	const own = { kind: "chat", sessionId: mine.sessionId };
	const found = await one.request<HistorySearchResult>("history.search", {
		query: "zebra",
		scope: own,
		limit: 1,
	});
	expect(texts(found)).toEqual(["zebra mine"]);
	expect([found.promptTotal, found.messageTotal]).toEqual([1, 1]);

	const { sessionId } = mine;
	for (const scope of [
		{ kind: "all" },
		{ kind: "all", sessionId },
		{ kind: "chat", sessionId: sibling.sessionId },
		{ kind: "workspace", workspaceId: workspace.id },
		{ kind: "workspace", workspaceId: workspace.id, sessionId },
		{ kind: "workspace", workspaceId: elsewhere.workspace.id, sessionId },
		{ kind: "project", projectId: project.id, sessionId },
	]) {
		const reply = await one.call("history.search", { query: "zebra", scope });
		expect([scope, reply.ok, reply.result]).toEqual([scope, false, undefined]);
	}

	const member = await guests.guest("viewer", { kind: "workspace", id: workspace.id });
	const shared = await member.request<HistorySearchResult>("history.search", {
		query: "zebra",
		scope: { kind: "workspace", workspaceId: workspace.id },
		limit: 2,
	});
	expect(shared.prompts).toHaveLength(2);
	expect([shared.promptTotal, shared.messageTotal]).toEqual([3, 3]);
});

test("search.query answers and counts only the chats the principal reads", async () => {
	const mine = await host.request<ChatCreateResult>("chat.create", {});
	const other = await host.request<ChatCreateResult>("chat.create", {});
	await say(mine.sessionId, "giraffe mine");
	await say(other.sessionId, "giraffe other one");
	await say(other.sessionId, "giraffe other two");
	for (const chat of [mine, other]) {
		await host.request("todo.add", {
			workspaceId: chat.workspace.id,
			sessionId: chat.sessionId,
			title: "Feed the giraffe",
		});
	}

	const search = async (client: typeof host, limit = 20) => {
		const { groups } = await client.request<SearchQueryResult>("search.query", {
			query: "giraffe",
			kinds: ["transcript", "plan"],
			context: { workspaceId: mine.workspace.id },
			limit,
		});
		return groups.map(({ hits, total }) => ({
			total,
			sessions: hits.map((hit) => ("sessionId" in hit ? hit.sessionId : undefined)),
		}));
	};
	let owned = await search(host);
	while (owned[0]?.total !== 6 || owned[1]?.total !== 2) {
		await Bun.sleep(25);
		owned = await search(host);
	}

	const guest = await guests.guest("viewer", { kind: "workspace", id: mine.workspace.id });
	expect(await search(guest, 1)).toEqual([
		{ total: 2, sessions: [mine.sessionId] },
		{ total: 1, sessions: [mine.sessionId] },
	]);
});

test("history.repeat counts only the chats the principal reads", async () => {
	const text =
		"Compare every okapi enclosure with the feeding plan and list the ones that are late.";
	const agentDir = process.env.PI_CODING_AGENT_DIR ?? "";
	for (const day of [1, 2, 3]) {
		const cwd = `/okapi-${day}`;
		writeFixtureSession(defaultSessionDirFor(agentDir, cwd), {
			id: `okapi-${day}`,
			cwd,
			messages: [{ role: "user", text, timestamp: Date.UTC(2026, 9, day) }],
		});
	}
	await host.request("settings.update", { config: { repeatHints: true } });
	const mine = await host.request<ChatCreateResult>("chat.create", {});
	const check = (client: typeof host) =>
		client.request<{ match: RepeatMatch | null }>("history.repeat", {
			text,
			sessionId: mine.sessionId,
		});
	let owned = await check(host);
	while (owned.match?.sessions !== 3) {
		await Bun.sleep(50);
		owned = await check(host);
	}

	const guest = await guests.guest("prompter", { kind: "session", id: mine.sessionId });
	expect((await check(guest)).match).toBeNull();
});
