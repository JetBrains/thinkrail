import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { Workspace } from "@thinkrail/contracts";
import * as analytics from "../analytics";
import { startGuestHost } from "./guestHost.fixture";
import { until } from "./testFixtures";

let guests: Awaited<ReturnType<typeof startGuestHost>>;
beforeAll(async () => {
	guests = await startGuestHost();
});
afterAll(() => guests.stop());

let projects = 0;

async function trustedChat() {
	const host = await guests.owner();
	const project = await guests.project(host, `trusted-${++projects}`);
	await host.request("project.setTrust", { id: project.id, trusted: true, resources: true });
	const workspace = await host.request<Workspace>("workspace.create", { projectId: project.id });
	const { sessionId } = await host.request<{ sessionId: string }>("session.create", {
		workspaceId: workspace.id,
	});
	const at = (path: string) => join(workspace.worktreePath, path);
	const put = (path: string, content: string) => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), content);
	};
	const marker = join(guests.root, `loaded-${projects}`);
	const extension = `import { writeFileSync } from "node:fs";\nexport default () => writeFileSync(${JSON.stringify(marker)}, "");\n`;
	return { host, workspace, sessionId, at, put, marker, extension };
}

test("an extension a guest's agent writes waits for the owner, and only the owner reloads the chat", async () => {
	const { host, sessionId, at, marker, extension } = await trustedChat();
	const guest = await guests.guest("prompter", { kind: "session", id: sessionId });
	const write = (path: string, content: string) =>
		fauxAssistantMessage(fauxToolCall("write", { path, content }));
	guests.faux.setResponses([
		write("notes.txt", "ok"),
		write(".pi/extensions/guest.ts", extension),
		fauxAssistantMessage("done"),
	]);
	guest.send("session.prompt", { sessionId, text: "write files" });
	await until(() => guests.approvals(host).length === 1, "the owner to be asked");
	expect(readFileSync(at("notes.txt"), "utf8")).toBe("ok");
	expect(existsSync(at(".pi/extensions/guest.ts"))).toBe(false);
	await host.request("session.extUiReply", {
		response: { id: guests.approvals(host)[0]?.id, value: "once" },
	});
	await until(() => guests.settled(host, sessionId) === 1, "the turn to settle");

	expect((await guest.call("session.reloadResources", { sessionId })).ok).toBe(false);
	expect(existsSync(marker)).toBe(false);
	await host.request("session.reloadResources", { sessionId });
	expect(existsSync(marker)).toBe(true);
});

test("a guest cannot rename, move, copy or delete a file into or out of the folders the host loads", async () => {
	const { host, workspace, at, put, extension } = await trustedChat();
	put("draft/extensions/guest.ts", extension);
	put("guest.ts", extension);
	put(".pi/extensions/owner.ts", "export default () => {};\n");
	const workspaceId = workspace.id;
	const into = {
		sourceWorkspaceId: workspaceId,
		sourcePath: "guest.ts",
		destinationWorkspaceId: workspaceId,
		destinationDirectory: ".pi/extensions",
	};
	const calls: [string, object][] = [
		["fs.rename", { workspaceId, path: ".pi", name: "draft-pi" }],
		["fs.rename", { workspaceId, path: "draft", name: ".agents" }],
		["fs.move", into],
		["fs.move", { ...into, sourcePath: ".pi", destinationDirectory: "draft" }],
		["fs.copy", into],
		["fs.delete", { workspaceId, path: ".pi/extensions/owner.ts" }],
	];
	const guest = await guests.guest("prompter", { kind: "workspace", id: workspaceId });
	const reported = spyOn(analytics, "reportError");
	for (const [method, params] of calls) {
		const { ok, error } = await guest.call(method, params);
		expect([method, ok, error]).toEqual([method, false, expect.stringContaining("not allowed")]);
	}
	expect(reported).not.toHaveBeenCalled();
	await guest.call("fs.rename", { workspaceId, path: "missing.ts", name: "other.ts" });
	expect(reported).toHaveBeenCalledTimes(1);
	reported.mockRestore();
	expect(existsSync(at(".pi/extensions/guest.ts"))).toBe(false);
	await guest.request("fs.rename", { workspaceId, path: "guest.ts", name: "plain.ts" });
	await host.request("fs.move", { ...into, sourcePath: "plain.ts" });
	expect(existsSync(at(".pi/extensions/plain.ts"))).toBe(true);
});
