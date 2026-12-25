import { describe, expect, test } from "bun:test";
import { METHOD_POLICIES } from "@thinkrail/contracts";
import {
	AccessDeniedError,
	authorize,
	canReach,
	canSee,
	holdsGrant,
	type ResourceLocator,
} from "./authorize";
import { type Grant, LOCAL_OWNER, type Principal } from "./principal";

const locator: ResourceLocator = {
	projectOfWorkspace: (id) => ({ w1: "p1", w2: "p1", w3: "p2" })[id],
	workspaceOfSession: (id) => ({ s1: "w1", s2: "w2", s3: "w3" })[id],
	workspaceOfTerminal: (id) => ({ t1: "w1", t3: "w3" })[id],
	sessionOfDialog: (id) => ({ d1: "s1" })[id],
};

const person = (...grants: Grant[]): Principal => ({ id: "olya", kind: "person", grants });

const allowed = (principal: Principal, method: string, params: unknown, now?: number): boolean => {
	try {
		authorize(principal, method, params, locator, now);
		return true;
	} catch (error) {
		if (error instanceof AccessDeniedError) return false;
		throw error;
	}
};

describe("authorize", () => {
	test("lets the local owner make any request, known or not", () => {
		expect(allowed(LOCAL_OWNER, "settings.update", { config: {} })).toBe(true);
		expect(allowed(LOCAL_OWNER, "terminal.write", { id: "t-unknown", data: "ls\n" })).toBe(true);
		expect(allowed(LOCAL_OWNER, "no.such.method", {})).toBe(true);
	});

	test("refuses unknown methods and host-wide requests to a scoped principal", () => {
		const viewer = person({ role: "viewer", on: { kind: "project", id: "p1" } });
		expect(allowed(viewer, "no.such.method", {})).toBe(false);
		expect(allowed(viewer, "settings.update", { config: {} })).toBe(false);
		expect(allowed(viewer, "workspace.listCreations", {})).toBe(false);
		expect(allowed(viewer, "provider.status", {})).toBe(false);
	});

	test("lets any granted principal call a catalog or a shared host read, but not a principal without a live grant", () => {
		const viewer = person({ role: "viewer", on: { kind: "session", id: "s1" } });
		for (const method of ["project.list", "session.stateList", "model.list", "themes.list"]) {
			expect([method, allowed(viewer, method, {})]).toEqual([method, true]);
		}
		expect(allowed(viewer, "presence.update", { sessionId: null })).toBe(true);
		expect(allowed(viewer, "presence.update", { sessionId: "s1" })).toBe(true);
		expect(allowed(viewer, "presence.update", { sessionId: "s2" })).toBe(false);
		const expired = person({ role: "viewer", on: { kind: "session", id: "s1" }, expiresAt: 10 });
		expect(allowed(expired, "project.list", {}, 20)).toBe(false);
		expect(allowed(person(), "model.list", {})).toBe(false);
	});

	test("lists a project's workspaces and a workspace's chats to whoever sees them", () => {
		const chat = person({ role: "prompter", on: { kind: "session", id: "s1" } });
		expect(allowed(chat, "workspace.list", { projectId: "p1" })).toBe(true);
		expect(allowed(chat, "workspace.list", { projectId: "p2" })).toBe(false);
		expect(allowed(chat, "session.list", { workspaceId: "w1" })).toBe(true);
		expect(allowed(chat, "session.list", { workspaceId: "w2" })).toBe(false);
		expect(allowed(chat, "fs.readDir", { workspaceId: "w1", path: "" })).toBe(false);
	});

	test("a prompter settles a workspace but cannot remove it or close its project", () => {
		const prompter = person({ role: "prompter", on: "host" });
		const full = person({ role: "full", on: "host" });
		expect(allowed(prompter, "workspace.settle", { id: "w1" })).toBe(true);
		for (const [method, id] of [
			["project.close", "p1"],
			["workspace.remove", "w1"],
			["workspace.removeSettled", "w1"],
		] as const) {
			expect([method, allowed(prompter, method, { id })]).toEqual([method, false]);
			expect([method, allowed(full, method, { id })]).toEqual([method, true]);
		}
	});

	test("a guest who writes in a chat, or on the whole host, cannot delete it", () => {
		const target = { workspaceId: "w1", sessionId: "s1" };
		const chat = person({ role: "prompter", on: { kind: "session", id: "s1" } });
		const prompter = person({ role: "prompter", on: "host" });
		const full = person({ role: "full", on: "host" });
		for (const method of ["session.delete", "chat.delete"] as const) {
			for (const guest of [chat, prompter]) {
				expect([method, allowed(guest, method, target)]).toEqual([method, false]);
			}
			expect([method, allowed(full, method, target)]).toEqual([method, true]);
		}
		expect(allowed(chat, "session.rename", { ...target, title: "a" })).toBe(true);
	});

	test("a prompter sees that terminals are open but cannot add, use or close one", () => {
		const prompter = person({ role: "prompter", on: "host" });
		const full = person({ role: "full", on: "host" });
		expect(allowed(prompter, "terminal.list", { workspaceId: "w1" })).toBe(true);
		for (const [method, params] of [
			["terminal.reserve", { workspaceId: "w1", tabKey: "t1" }],
			["terminal.attach", { workspaceId: "w1", tabKey: "t1" }],
			["terminal.close", { workspaceId: "w1", tabKey: "t1", force: true }],
			["terminal.write", { id: "term1" }],
			["terminal.resize", { id: "term1" }],
		] as const) {
			expect([method, allowed(prompter, method, params)]).toEqual([method, false]);
			expect([method, allowed(full, method, params)]).toEqual([method, true]);
		}
	});

	test("a prompter of the whole host drafts a PR but cannot push, merge or delete a remote branch", () => {
		const prompter = person({ role: "prompter", on: "host" });
		const full = person({ role: "full", on: "host" });
		expect(allowed(prompter, "pr.generate", { workspaceId: "w1", sessionId: "s1" })).toBe(true);
		for (const method of [
			"workspace.push",
			"workspace.deleteRemoteBranch",
			"pr.open",
			"pr.ready",
			"pr.reopen",
			"pr.merge",
		]) {
			expect([method, allowed(prompter, method, { workspaceId: "w1" })]).toEqual([method, false]);
			expect([method, allowed(full, method, { workspaceId: "w1" })]).toEqual([method, true]);
		}
	});

	test("a viewer of one chat reads it and nothing else", () => {
		const viewer = person({ role: "viewer", on: { kind: "session", id: "s1" } });
		expect(allowed(viewer, "session.getMessages", { sessionId: "s1", workspaceId: "w1" })).toBe(
			true,
		);
		expect(allowed(viewer, "session.getStats", { sessionId: "s1" })).toBe(true);
		expect(allowed(viewer, "session.prompt", { sessionId: "s1", text: "hi" })).toBe(false);
		expect(allowed(viewer, "session.getMessages", { sessionId: "s2", workspaceId: "w2" })).toBe(
			false,
		);
		expect(allowed(viewer, "session.getMessages", { sessionId: "s1", workspaceId: "w2" })).toBe(
			false,
		);
		expect(allowed(viewer, "fs.readFile", { workspaceId: "w1", path: "a" })).toBe(false);
	});

	test("a prompter in a workspace writes there but cannot run commands or change the host", () => {
		const prompter = person({ role: "prompter", on: { kind: "workspace", id: "w1" } });
		expect(allowed(prompter, "session.prompt", { sessionId: "s1", text: "hi" })).toBe(true);
		expect(allowed(prompter, "fs.readFile", { workspaceId: "w1", path: "a" })).toBe(true);
		expect(allowed(prompter, "session.extUiReply", { response: { id: "d1", value: true } })).toBe(
			true,
		);
		expect(allowed(prompter, "terminal.write", { id: "t1", data: "ls\n" })).toBe(false);
		expect(allowed(prompter, "session.prompt", { sessionId: "s2", text: "hi" })).toBe(false);
		expect(allowed(prompter, "settings.update", { config: {} })).toBe(false);
	});

	test("a project grant covers its workspaces, sessions and terminals at the role's level", () => {
		const full = person({ role: "full", on: { kind: "project", id: "p1" } });
		expect(allowed(full, "terminal.write", { id: "t1", data: "ls\n" })).toBe(true);
		expect(allowed(full, "session.prompt", { sessionId: "s2", text: "hi" })).toBe(true);
		expect(allowed(full, "terminal.write", { id: "t3", data: "ls\n" })).toBe(false);
		expect(allowed(full, "project.setTrust", { id: "p1", trusted: true })).toBe(false);
		const owner = person({ role: "owner", on: { kind: "project", id: "p1" } });
		expect(allowed(owner, "project.setTrust", { id: "p1", trusted: true })).toBe(true);
	});

	test("full access and owner stay two roles: full reaches every method but the host's own settings, trust and people", () => {
		const full = person({ role: "full", on: "host" });
		const owner = person({ role: "owner", on: "host" });
		for (const [method, { access }] of Object.entries(METHOD_POLICIES)) {
			expect([method, allowed(full, method, {})]).toEqual([method, access !== "admin"]);
			expect([method, allowed(owner, method, {})]).toEqual([method, true]);
		}
		for (const method of [
			"access.invite",
			"access.setRole",
			"access.rotateOwnerToken",
			"settings.update",
			"host.update",
		]) {
			expect([method, allowed(full, method, {})]).toEqual([method, false]);
		}
	});

	test("checks every named resource, array elements included", () => {
		const prompter = person({ role: "prompter", on: { kind: "workspace", id: "w1" } });
		const copy = { sourcePath: "a", destinationDirectory: "" };
		expect(
			allowed(prompter, "fs.copy", {
				...copy,
				sourceWorkspaceId: "w1",
				destinationWorkspaceId: "w1",
			}),
		).toBe(true);
		expect(
			allowed(prompter, "fs.copy", {
				...copy,
				sourceWorkspaceId: "w1",
				destinationWorkspaceId: "w2",
			}),
		).toBe(false);
		const viewer = person(
			{ role: "viewer", on: { kind: "workspace", id: "w1" } },
			{ role: "viewer", on: { kind: "workspace", id: "w2" } },
		);
		expect(allowed(viewer, "workspace.removalCheck", { ids: ["w1", "w2"] })).toBe(true);
		expect(allowed(viewer, "workspace.removalCheck", { ids: ["w1", "w3"] })).toBe(false);
	});

	test("refuses a resource the host cannot place", () => {
		const viewer = person({ role: "viewer", on: { kind: "project", id: "p1" } });
		expect(allowed(viewer, "session.getStats", { sessionId: "s-not-loaded" })).toBe(false);
	});

	test("ignores an expired grant", () => {
		const grant: Grant = { role: "viewer", on: { kind: "session", id: "s1" }, expiresAt: 1_000 };
		expect(allowed(person(grant), "session.getStats", { sessionId: "s1" }, 999)).toBe(true);
		expect(allowed(person(grant), "session.getStats", { sessionId: "s1" }, 1_000)).toBe(false);
	});

	test("refuses with the ACCESS_DENIED wire code", () => {
		const viewer = person({ role: "viewer", on: { kind: "session", id: "s1" } });
		expect(() => authorize(viewer, "settings.update", {}, locator)).toThrow(AccessDeniedError);
		try {
			authorize(viewer, "settings.update", {}, locator);
		} catch (error) {
			expect((error as AccessDeniedError).code).toBe("ACCESS_DENIED");
		}
	});
});

describe("catalog visibility", () => {
	const scopes = [
		{ kind: "session", id: "s1" },
		{ kind: "workspace", id: "w1" },
		{ kind: "project", id: "p1" },
	] as const;
	const roles = ["viewer", "prompter", "full"] as const;

	for (const on of scopes) {
		for (const role of roles) {
			test(`a ${role} of ${on.kind} ${on.id} reaches what is inside it and sees what holds it`, () => {
				const principal = person({ role, on });
				const reached = (kind: "project" | "workspace" | "session", id: string) =>
					canReach(principal, "read", { kind, id }, locator);
				const seen = (kind: "project" | "workspace" | "session", id: string) =>
					canSee(principal, "read", { kind, id }, locator);
				expect(seen("project", "p1")).toBe(true);
				expect(seen("workspace", "w1")).toBe(true);
				expect(reached("session", "s1")).toBe(true);
				expect(seen("project", "p2")).toBe(false);
				expect(seen("workspace", "w3")).toBe(false);
				expect(seen("session", "s3")).toBe(false);
				expect(reached("workspace", "w1")).toBe(on.kind !== "session");
				expect(reached("project", "p1")).toBe(on.kind === "project");
				expect(seen("workspace", "w2")).toBe(on.kind === "project");
				expect(seen("session", "s2")).toBe(on.kind === "project");
				expect(canReach(principal, "write", { kind: "session", id: "s1" }, locator)).toBe(
					role !== "viewer",
				);
				expect(canReach(principal, "execute", { kind: "session", id: "s1" }, locator)).toBe(
					role === "full",
				);
			});
		}
	}

	test("a host grant reaches and sees everything, an expired one nothing", () => {
		const host = person({ role: "viewer", on: "host" });
		expect(canReach(host, "read", { kind: "session", id: "s-not-loaded" }, locator)).toBe(true);
		const expired = person({ role: "full", on: { kind: "project", id: "p1" }, expiresAt: 5 });
		expect(canSee(expired, "read", { kind: "project", id: "p1" }, locator, 6)).toBe(false);
		expect(holdsGrant(expired, "read", 4)).toBe(true);
		expect(holdsGrant(expired, "read", 6)).toBe(false);
	});
});
