import { afterAll, beforeAll, expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { ChatCreateResult, HistorySearchResult, Workspace } from "@thinkrail/contracts";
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
