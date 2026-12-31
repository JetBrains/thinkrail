import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { useIsolatedHost } from "./isolatedHost.fixture";
import { connectClient } from "./testFixtures";

const host = useIsolatedHost("error-detail", { gitCeiling: true });

test("a failed request carries the host's reason beside its code and English message", async () => {
	const { socket, send, reply } = await connectClient(host.server.port, "error-detail");
	const request = async (id: string, method: string, params: unknown) => {
		send(id, method, params);
		return reply(id);
	};
	const plain = join(host.root, "plain");
	mkdirSync(plain);

	expect(await request("plain", "project.open", { path: plain })).toEqual({
		id: "plain",
		ok: false,
		error: `Not a git repository: ${plain}`,
		errorCode: "NOT_GIT",
		errorDetail: { reason: "not-repository", params: { path: plain } },
	});
	const uncoded = await request("relative", "project.open", { path: "relative/folder" });
	expect(uncoded.ok).toBe(false);
	expect(uncoded).not.toHaveProperty("errorCode");
	expect(uncoded).not.toHaveProperty("errorDetail");
	socket.close();
});
