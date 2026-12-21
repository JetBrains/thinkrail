import { expect, test } from "bun:test";
import type { NodeProfile } from "pi-subagents";
import { peerCeiling } from "./peerChats";

const profile = (access: NodeProfile["access"]): NodeProfile => ({
	relation: "worker",
	access,
	ask: "parent",
	spawn: { depth: 1, agents: "all" },
	backgroundCommands: true,
	budget: {},
	depth: 1,
});

test("an isolated ceiling holds a peer chat to verify, since a peer works in the shared workspace", () => {
	const ceiling = { access: "isolated" as const, depth: 2, backgroundCommands: true };
	expect(peerCeiling(profile("edit"), ceiling)).toMatchObject({
		access: "verify",
		backgroundCommands: false,
	});
	expect(peerCeiling(profile("verify"), ceiling).access).toBe("verify");
	expect(peerCeiling(profile("read-only"), ceiling).access).toBe("read-only");
	expect(peerCeiling(profile("edit"), { ...ceiling, access: "edit" }).access).toBe("edit");
});
