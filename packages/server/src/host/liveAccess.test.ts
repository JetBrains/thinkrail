import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
	type ChatCreateResult,
	type PresenceChanged,
	type TerminalDataPush,
	type Workspace,
	WS_CHANNELS,
	type WsResult,
} from "@thinkrail/contracts";
import { setTrashImplementationForTests } from "../trash";
import { startGuestHost } from "./guestHost.fixture";
import { until } from "./testFixtures";

type GuestHost = Awaited<ReturnType<typeof startGuestHost>>;
type Client = Awaited<ReturnType<GuestHost["guest"]>>;

let host: GuestHost;
let owner: Client;
let workspaceId: string;
const savedShell = process.env.SHELL;

beforeAll(async () => {
	process.env.SHELL = "/bin/sh";
	setTrashImplementationForTests(async (input) => {
		for (const path of typeof input === "string" ? [input] : input) {
			rmSync(path, { recursive: true, force: true });
		}
	});
	host = await startGuestHost();
	owner = await host.owner();
	const project = await host.project(owner, "live-access");
	const [workspace] = await owner.request<Workspace[]>("workspace.list", {
		projectId: project.id,
	});
	workspaceId = workspace?.id ?? "";
});

afterAll(async () => {
	await host.stop();
	setTrashImplementationForTests(undefined);
	if (savedShell === undefined) delete process.env.SHELL;
	else process.env.SHELL = savedShell;
});

const output = (client: Client): string =>
	client
		.pushes<TerminalDataPush>(WS_CHANNELS.terminalData)
		.map((push) => push.data)
		.join("");

async function openTicking(client: Client, tabKey: string): Promise<string> {
	const { id } = await client.request<WsResult<"terminal.attach">>("terminal.attach", {
		workspaceId,
		tabKey,
	});
	await client.request("terminal.write", {
		id,
		data: "while :; do echo tick; sleep 0.05; done\r",
	});
	await until(() => output(client).includes("tick\r\ntick"), "the terminal to tick");
	return id;
}

describe.skipIf(process.platform === "win32")(
	"open terminals follow the access that is left",
	() => {
		test("a person who may only read now stops getting output, on the same page too", async () => {
			const sam = host.person("full");
			const page = await sam.connect("sam-page");
			await openTicking(page, "lowered");
			await owner.request("access.setRole", { personId: sam.id, role: "viewer" });
			await until(() => page.closed(), "the page's socket to close");
			const reader = await sam.connect("sam-page");
			await Bun.sleep(300);
			expect(output(reader)).toBe("");
			await owner.request("access.setRole", { personId: sam.id, role: "full" });
			await until(() => reader.closed(), "the reader's socket to close");
			const full = await sam.connect("sam-page");
			const attached = await full.request<WsResult<"terminal.attach">>("terminal.attach", {
				workspaceId,
				tabKey: "lowered",
			});
			expect(attached).toMatchObject({ created: false, replay: expect.stringContaining("tick") });
			await until(() => output(full).includes("tick"), "output once access is back");
			full.close();
		});

		test("somebody else under the same client key gets no output", async () => {
			const page = await host.person("full").connect("shared-page");
			await openTicking(page, "shared");
			const reader = await host.person("viewer").connect("shared-page");
			await Bun.sleep(300);
			expect(output(reader)).toBe("");
			reader.close();
		});

		test("a reconnect that keeps its access keeps its terminal", async () => {
			const sam = host.person("full");
			const page = await sam.connect("kept-page");
			await openTicking(page, "kept");
			page.close();
			const again = await sam.connect("kept-page");
			await until(() => output(again).includes("tick"), "output on the new socket");
			again.close();
		});

		test("access that runs out closes the connection, which comes back with what is left", async () => {
			const sam = host.person("full", { kind: "workspace", id: workspaceId }, Date.now() + 1_500);
			const page = await sam.connect("timed-page");
			await openTicking(page, "timed");
			await until(() => page.closed(), "the page's socket to close when access ends");
			const again = await sam.connect("timed-page");
			await Bun.sleep(1_300);
			expect(again.closed()).toBe(false);
			expect(output(again)).toBe("");
			expect(await again.call("workspace.list", { projectId: "any" })).toMatchObject({
				ok: false,
				errorCode: "ACCESS_DENIED",
			});
			again.close();
		});
	},
);

describe("a request sent again after a dropped connection", () => {
	test("gets its own saved answer, though carrying it out took away what the check looks for", async () => {
		const { sessionId } = await owner.request<WsResult<"session.create">>("session.create", {
			workspaceId,
		});
		const guest = host.person("prompter", { kind: "session", id: sessionId });
		const params = { sessionId, workspaceId };
		const before = await guest.connect("resending-page");
		expect(await before.call("session.delete", params, "delete-1")).toMatchObject({ ok: true });
		before.close();
		const after = await guest.connect("resending-page");
		expect(await after.call("session.delete", params, "delete-1")).toMatchObject({ ok: true });
		expect(await after.call("session.delete", params, "delete-2")).toMatchObject({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});
		after.close();
	});

	test("is never answered with what another person was told", async () => {
		const chat = await owner.request<ChatCreateResult>("chat.create", {});
		const mine = await host.owner("reused-page");
		expect(await mine.call("project.list", {}, "list-1")).toMatchObject({ ok: true });
		const guest = await host
			.person("viewer", { kind: "session", id: chat.sessionId })
			.connect("reused-page");
		const reply = await guest.call("project.list", {}, "list-1");
		expect(reply).toMatchObject({ ok: false });
		expect(reply).not.toHaveProperty("result");
		guest.close();
	});
});

test("a page that comes back before its old connection is gone learns again who is in the chat", async () => {
	const { sessionId } = await owner.request<ChatCreateResult>("chat.create", {});
	const olivia = await host.owner();
	const sam = host.person("prompter", { kind: "session", id: sessionId });
	const look = { sessionId };
	const names = (client: Client) =>
		client
			.pushes<PresenceChanged>(WS_CHANNELS.presenceChanged)
			.at(-1)
			?.viewers.map((viewer) => viewer.owner);
	await olivia.request("presence.update", look);
	const old = await sam.connect("roaming-page");
	await old.request("presence.update", look);
	await until(() => names(old)?.length === 2, "both people on the first connection");
	const next = await sam.connect("roaming-page");
	await next.request("presence.update", look);
	await until(() => names(next)?.length === 2, "both people on the new connection");
	await until(() => names(olivia)?.length === 2, "both people on the owner's page");
	next.close();
	olivia.close();
});
