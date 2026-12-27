import { describe, expect, test } from "bun:test";
import { AccessDeniedError, authorize, type ResourceLocator } from "./authorize";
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
		expect(allowed(viewer, "project.list", {})).toBe(false);
		expect(allowed(viewer, "session.stateList", {})).toBe(false);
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
