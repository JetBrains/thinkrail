import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { TranscriptMessage, Workspace } from "@thinkrail/contracts";
import { loadReceivedSends, RECEIVED_SENDS_LIMIT } from "../persistence";
import { startGuestHost } from "./guestHost.fixture";
import { ReceivedSends } from "./receivedSends";
import { until } from "./testFixtures";

const saved = process.env.THINKRAIL_DATA_DIR;
let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "trpi-received-sends-"));
	process.env.THINKRAIL_DATA_DIR = root;
});
afterEach(() => {
	if (saved === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = saved;
	rmSync(root, { recursive: true, force: true });
});

const request = (id: string) => ({ clientKey: "client", id, fingerprint: "f" });
const ran = async () => "ran";
const refused = { code: "SEND_ALREADY_RECEIVED" };

test("a message the host took but never answered is refused, not run or confirmed, after a crash", async () => {
	void new ReceivedSends().run("session.prompt", request("1"), () => new Promise(() => {}));
	const restarted = new ReceivedSends();
	await expect(restarted.run("session.prompt", request("1"), ran)).rejects.toMatchObject(refused);
	expect(await restarted.run("session.prompt", request("2"), ran)).toBe("ran");
	expect(statSync(join(root, "received-sends.json")).mode & 0o777).toBe(0o600);
});

test("a refused message is forgotten, so its resend runs", async () => {
	const refuse = () => Promise.reject(new Error("no API key"));
	await expect(new ReceivedSends().run("session.steer", request("1"), refuse)).rejects.toThrow(
		"no API key",
	);
	expect(await new ReceivedSends().run("session.steer", request("1"), ran)).toBe("ran");
});

test("only messages are recorded, and only the newest are kept", async () => {
	const sends = new ReceivedSends();
	await sends.run("session.list", request("read"), ran);
	expect(loadReceivedSends()).toEqual([]);
	for (let id = 0; id <= RECEIVED_SENDS_LIMIT; id++)
		await sends.run("session.followUp", request(String(id)), ran);
	expect(loadReceivedSends()).toHaveLength(RECEIVED_SENDS_LIMIT);
	await expect(sends.run("session.followUp", request("1"), ran)).rejects.toMatchObject(refused);
	expect(await sends.run("session.followUp", request("0"), ran)).toBe("ran");
}, 30_000);

test("a prompt sent again to the restarted host does not run a second time", async () => {
	const host = await startGuestHost();
	try {
		const text = "delete the build folder";
		let runs = 0;
		host.faux.setResponses(
			Array.from({ length: 4 }, () => (context, options) => {
				if (JSON.stringify(context.messages.at(-1)).includes(text)) runs++;
				if (runs > 1) return fauxAssistantMessage("done");
				return new Promise((resolve) => {
					options?.signal?.addEventListener("abort", () =>
						resolve(fauxAssistantMessage("cut", { stopReason: "aborted" })),
					);
				});
			}),
		);
		const first = await host.owner("page");
		const project = await host.project(first, "repo");
		const [workspace] = await first.request<Workspace[]>("workspace.list", {
			projectId: project.id,
		});
		const workspaceId = workspace?.id;
		const { sessionId } = await first.request<{ sessionId: string }>("session.create", {
			workspaceId,
		});
		first.send("session.prompt", { sessionId, text }, "p1");
		await until(() => runs === 1, "the first run");
		await host.restart();

		const again = await host.owner("page");
		const read = () =>
			again.request<{ messages: TranscriptMessage[] }>("session.getMessages", {
				sessionId,
				workspaceId,
			});
		expect((await read()).messages.filter((message) => message.role === "user")).toHaveLength(1);
		const reply = await again.call("session.prompt", { sessionId, text }, "p1");
		expect(reply).toMatchObject({ ok: false, errorCode: "SEND_ALREADY_RECEIVED" });
		expect(runs).toBe(1);
		expect((await read()).messages.filter((message) => message.role === "user")).toHaveLength(1);
	} finally {
		await host.stop();
	}
}, 30_000);

test("a message sent to a chat the restarted host has not opened yet runs once, from a guest too", async () => {
	const host = await startGuestHost();
	try {
		host.faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage("done")));
		const first = await host.owner("page");
		const project = await host.project(first, "repo");
		const [workspace] = await first.request<Workspace[]>("workspace.list", {
			projectId: project.id,
		});
		const workspaceId = workspace?.id;
		const chat = async (text: string) => {
			const { sessionId } = await first.request<{ sessionId: string }>("session.create", {
				workspaceId,
			});
			await first.request("session.prompt", { sessionId, text });
			await until(() => host.settled(first, sessionId) === 1, "the first turn");
			return sessionId;
		};
		const [prompted, steered, followed, shared, gone] = [
			await chat("one"),
			await chat("two"),
			await chat("three"),
			await chat("four"),
			await chat("five"),
		];
		const sam = host.person("prompter", { kind: "session", id: shared });
		await host.restart();

		const again = await host.owner("page");
		const guest = await sam.connectAgain("sam-page");
		const stopped = await again.call("session.abort", { sessionId: prompted });
		expect(stopped).toMatchObject({ ok: true });
		const sends = [
			again.call("session.prompt", { sessionId: prompted, text: "queued a" }, "p1"),
			again.call("session.prompt", { sessionId: prompted, text: "queued a" }, "p1"),
			again.call("session.steer", { sessionId: steered, text: "queued b" }, "p2"),
			again.call("session.followUp", { sessionId: followed, text: "queued c" }, "p3"),
			guest.call("session.prompt", { sessionId: shared, text: "queued d" }, "p4"),
		];
		expect((await Promise.all(sends)).map((reply) => reply.error)).toEqual(
			sends.map(() => undefined),
		);
		for (const [client, sessionId, text] of [
			[again, prompted, "queued a"],
			[again, steered, "queued b"],
			[again, followed, "queued c"],
			[guest, shared, "queued d"],
		] as const) {
			await until(() => host.settled(client, sessionId) === 1, `the answer to ${text}`);
			const { messages } = await client.request<{ messages: TranscriptMessage[] }>(
				"session.getMessages",
				{ sessionId, workspaceId },
			);
			const asked = messages.filter((message) => message.role === "user");
			expect(asked).toHaveLength(2);
			expect(JSON.stringify(asked.at(-1))).toContain(text);
		}
		expect(await guest.call("session.prompt", { sessionId: gone, text: "x" })).toMatchObject({
			ok: false,
			errorCode: "ACCESS_DENIED",
		});
		expect(await again.call("session.prompt", { sessionId: "missing", text: "x" })).toMatchObject({
			ok: false,
			error: "Unknown session: missing",
		});
	} finally {
		await host.stop();
	}
}, 60_000);
