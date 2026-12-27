import { describe, expect, test } from "bun:test";
import {
	ACCESS_RESOURCE_KINDS,
	accessIncludes,
	METHOD_ACCESS_LEVELS,
	METHOD_POLICIES,
	type MethodAccess,
} from "./methodAccess";
import { WS_METHODS, type WsMethodName } from "./wsProtocol";

const policyOf = (method: WsMethodName) => METHOD_POLICIES[method];

describe("METHOD_POLICIES", () => {
	test("classifies exactly the wire methods", () => {
		expect(Object.keys(METHOD_POLICIES).sort()).toEqual(Object.values(WS_METHODS).sort());
	});

	test("names resources by a known kind and a one- or two-segment params path", () => {
		for (const [method, policy] of Object.entries(METHOD_POLICIES)) {
			for (const [kind, path] of policy.on ?? []) {
				expect({ method, kind, known: ACCESS_RESOURCE_KINDS.includes(kind) }).toEqual({
					method,
					kind,
					known: true,
				});
				expect(path).toMatch(/^[A-Za-z]+(\.[A-Za-z]+)?$/);
			}
		}
	});

	test("puts direct command execution and arbitrary host file reach at execute", () => {
		const execute: WsMethodName[] = [
			"terminal.attach",
			"terminal.write",
			"terminal.resize",
			"attachments.copyLocal",
			"fs.openExternally",
			"workspace.openIn",
			"project.open",
			"project.inspect",
			"project.init",
			"project.create",
			"project.cloneDestination",
			"project.clone",
			"project.cancelClone",
			"dialog.selectDirectory",
		];
		for (const method of execute)
			expect([method, policyOf(method).access]).toEqual([method, "execute"]);
	});

	test("puts host configuration, credentials, installed code and trust at admin", () => {
		const admin: WsMethodName[] = [
			"settings.update",
			"environment.get",
			"environment.update",
			"host.update",
			"provider.loginStart",
			"provider.logout",
			"customEndpoints.save",
			"packages.install",
			"extensions.update",
			"mcp.add",
			"mcp.approve",
			"mcp.login",
			"project.setTrust",
			"project.acknowledgeSkills",
			"skill.create",
			"rule.append",
			"template.save",
			"speech.install",
		];
		for (const method of admin)
			expect([method, policyOf(method).access]).toEqual([method, "admin"]);
	});

	test("puts every people and device method at host admin", () => {
		const access = (Object.keys(METHOD_POLICIES) as WsMethodName[]).filter(
			(method) => method.startsWith("access.") && method !== "access.viewToken",
		);
		expect(access.length).toBeGreaterThan(0);
		for (const method of access)
			expect([method, policyOf(method)]).toEqual([method, { access: "admin" }]);
	});

	test("lets anyone who reads a workspace mint a view token for it, without admin", () => {
		expect(policyOf("access.viewToken")).toEqual({
			access: "read",
			on: [["workspace", "workspaceId"]],
		});
	});

	test("lets a chat be read without write access", () => {
		const reads: WsMethodName[] = [
			"session.getMessages",
			"session.list",
			"session.stateList",
			"todo.list",
			"git.status",
			"git.diffFile",
			"fs.readFile",
			"review.get",
		];
		for (const method of reads) expect([method, policyOf(method).access]).toEqual([method, "read"]);
	});

	test("lets any reader manage its own device's Web Push, and push a chat it reads", () => {
		for (const method of [
			"push.vapidKey",
			"push.subscribe",
			"push.unsubscribe",
			"push.test",
		] as const) {
			expect([method, policyOf(method)]).toEqual([method, { access: "read" }]);
		}
		expect(policyOf("push.openChat")).toEqual({
			access: "read",
			on: [
				["workspace", "workspaceId"],
				["session", "sessionId"],
			],
		});
	});

	test("ties session calls to the session they act on", () => {
		expect(policyOf("session.prompt").on).toEqual([["session", "sessionId"]]);
		expect(policyOf("session.extUiReply").on).toEqual([["dialog", "response.id"]]);
		expect(policyOf("terminal.write").on).toEqual([["terminal", "id"]]);
	});
});

describe("accessIncludes", () => {
	test("orders read < write < execute < admin", () => {
		const levels: readonly MethodAccess[] = METHOD_ACCESS_LEVELS;
		expect(levels).toEqual(["read", "write", "execute", "admin"]);
		for (const [i, granted] of levels.entries()) {
			for (const [j, required] of levels.entries()) {
				expect(accessIncludes(granted, required)).toBe(i >= j);
			}
		}
	});
});
