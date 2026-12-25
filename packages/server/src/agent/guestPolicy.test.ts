import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ExtUiRequest } from "@thinkrail/contracts";
import {
	clearGuestDrivers,
	forgetGuestChat,
	guestCallNeedsOwner,
	guestDriversOf,
	guestToolPolicy,
	noteGuestDriver,
	ownerApprovedCall,
	setGuestApprovalStore,
	setGuestRootResolver,
} from "./guestPolicy";
import { resolveExtUi, setExtUiPublisher } from "./webUiContext";

let base: string;
let workspace: string;

beforeEach(() => {
	base = realpathSync(mkdtempSync(join(tmpdir(), "trpi-guest-policy-")));
	workspace = join(base, "worktree");
	mkdirSync(join(workspace, "src"), { recursive: true });
});

afterEach(() => {
	rmSync(base, { recursive: true, force: true });
	setExtUiPublisher(() => {});
	setGuestRootResolver(null);
	for (const id of ["chat", "other"]) forgetGuestChat(id);
	setGuestApprovalStore(null);
});

describe("guestCallNeedsOwner", () => {
	test("file tools inside the chat's folder run; outside it, or through a link out of it, they ask", () => {
		symlinkSync(base, join(workspace, "escape"));
		for (const tool of ["read", "grep", "find", "ls", "edit", "write"]) {
			expect([tool, guestCallNeedsOwner(tool, { path: "src/a.ts" }, workspace)]).toEqual([
				tool,
				false,
			]);
			expect([tool, guestCallNeedsOwner(tool, { path: "~/.ssh/config" }, workspace)]).toEqual([
				tool,
				true,
			]);
			expect([tool, guestCallNeedsOwner(tool, { path: "../outside" }, workspace)]).toEqual([
				tool,
				true,
			]);
			expect([tool, guestCallNeedsOwner(tool, { path: "escape/secret" }, workspace)]).toEqual([
				tool,
				true,
			]);
		}
		expect(guestCallNeedsOwner("ls", {}, workspace)).toBe(false);
		expect(guestCallNeedsOwner("read", { path: 42 }, workspace)).toBe(true);
	});

	test("a write where the host or git loads code from asks, however it is spelled; a read there does not", () => {
		mkdirSync(join(workspace, ".pi"));
		symlinkSync(".pi", join(workspace, "config"));
		for (const path of [
			".pi/extensions/a.ts",
			".PI/settings.json",
			"src/../.pi/mcp.json",
			"config/extensions/a.ts",
			join(workspace, ".agents/skills/a/SKILL.md"),
			"packages/app/.pi/extensions/a.ts",
			".husky/pre-push",
			".git",
		]) {
			for (const tool of ["edit", "write"]) {
				expect([path, guestCallNeedsOwner(tool, { path }, workspace)]).toEqual([path, true]);
			}
			expect([path, guestCallNeedsOwner("read", { path }, workspace)]).toEqual([path, false]);
		}
		for (const path of [".pirate/a.ts", "src/pi/a.ts", ".github/a.yml", ".gitignore"]) {
			expect([path, guestCallNeedsOwner("write", { path }, workspace)]).toEqual([path, false]);
		}
	});

	test("a spec created where the host or git loads code from asks; elsewhere it does not", () => {
		expect(guestCallNeedsOwner("spec_create", { path: "src/a/SPEC.md" }, workspace)).toBe(false);
		expect(guestCallNeedsOwner("spec_create", { path: ".agents/skills/a.md" }, workspace)).toBe(
			true,
		);
	});

	test("a subagent's task that pi would read as a slash command asks", () => {
		const call = (task: string) => guestCallNeedsOwner("Agent", { task }, workspace);
		expect(call("/deploy now")).toBe(true);
		expect(call("Read /deploy and report")).toBe(false);
	});

	test("shell and background commands, MCP, web, host and unknown tools ask; chat tools do not", () => {
		for (const tool of [
			"bash",
			"mcp__linear__create_issue",
			"tool_search",
			"web_search",
			"start_workspace",
			"workspace_status",
			"continue_in_workspace",
			"open_project",
			"some_installed_tool",
			"todo_installed_tool",
			"spec_installed_tool",
		]) {
			expect([tool, guestCallNeedsOwner(tool, { command: "ls" }, workspace)]).toEqual([tool, true]);
		}
		expect(guestCallNeedsOwner("background_command", { action: "start" }, workspace)).toBe(true);
		expect(guestCallNeedsOwner("background_command", { action: "output" }, workspace)).toBe(false);
		for (const tool of ["ask_user_question", "set_title", "Agent", "todo_write", "spec_get"]) {
			expect([tool, guestCallNeedsOwner(tool, {}, workspace)]).toEqual([tool, false]);
		}
	});
});

describe("guestToolPolicy", () => {
	type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

	function install(): (sessionId: string, toolCallId: string, command: string) => Promise<unknown> {
		let handler: Handler | undefined;
		const pi = {
			on: (name: string, next: Handler) => {
				if (name === "tool_call") handler = next;
			},
		} as unknown as ExtensionAPI;
		void guestToolPolicy(pi);
		return (sessionId, toolCallId, command) => {
			if (!handler) throw new Error("no tool_call handler");
			return handler(
				{ type: "tool_call", toolName: "bash", toolCallId, input: { command } },
				{ cwd: workspace, sessionManager: { getSessionId: () => sessionId } },
			);
		};
	}

	function owner(): ExtUiRequest[] {
		const asked: ExtUiRequest[] = [];
		setExtUiPublisher((request) => asked.push(request));
		return asked;
	}

	const answer = async (asked: ExtUiRequest[], index: number, value: string) => {
		while (asked.length <= index) await Bun.sleep(1);
		const request = asked[index];
		if (!request) throw new Error("not asked");
		resolveExtUi({ id: request.id, value });
		return request;
	};

	test("a chat no guest drives asks nothing", async () => {
		const asked = owner();
		const call = install();
		expect(await call("chat", "c1", "ls")).toBeUndefined();
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		clearGuestDrivers("chat");
		expect(await call("chat", "c2", "ls")).toBeUndefined();
		expect(asked).toEqual([]);
	});

	test("a guest's command waits for the owner: denied it is blocked, allowed once it runs and asks again", async () => {
		const asked = owner();
		const call = install();
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });

		const denied = call("chat", "c1", "cat ~/.ssh/config");
		const request = await answer(asked, 0, "deny");
		expect(request).toMatchObject({
			kind: "select",
			sessionId: "chat",
			toolCallId: "c1",
			toolInput: { command: "cat ~/.ssh/config" },
			answerAccess: "admin",
			guestApproval: { guests: ["Misha"], tool: "bash" },
			options: ["once", "guest", "deny"],
		});
		expect(await denied).toMatchObject({ block: true, reason: expect.stringContaining("owner") });

		const once = call("chat", "c2", "ls");
		await answer(asked, 1, "once");
		expect(await once).toBeUndefined();
		expect(ownerApprovedCall("c2")).toBe(true);

		const dismissed = call("chat", "c3", "ls");
		while (asked.length < 3) await Bun.sleep(1);
		const third = asked[2];
		if (!third) throw new Error("not asked");
		resolveExtUi({ id: third.id, value: null });
		expect(await dismissed).toMatchObject({ block: true });
	});

	test("allowed for the guest in this chat, that guest's later calls run without asking; a second guest asks", async () => {
		const asked = owner();
		const call = install();
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		const first = call("chat", "c1", "ls");
		await answer(asked, 0, "guest");
		expect(await first).toBeUndefined();
		expect(await call("chat", "c2", "ls")).toBeUndefined();
		clearGuestDrivers("chat");
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		expect(await call("chat", "c3", "ls")).toBeUndefined();
		expect(asked).toHaveLength(1);

		noteGuestDriver("chat", { personId: "p2", name: "Olya" });
		expect(guestDriversOf("chat").map((driver) => driver.name)).toEqual(["Misha", "Olya"]);
		const second = call("chat", "c4", "ls");
		const request = await answer(asked, 1, "once");
		expect(request).toMatchObject({ guestApproval: { guests: ["Olya"] } });
		expect(await second).toBeUndefined();
	});

	test("a lasting approval lives in the installed store, so a restart keeps it, and a deleted chat forgets it", async () => {
		const kept = new Set<string>();
		const store = () => ({
			has: (sessionId: string, personId: string) => kept.has(`${sessionId}/${personId}`),
			allow: (sessionId: string, personId: string) => {
				kept.add(`${sessionId}/${personId}`);
			},
			forgetSession: (sessionId: string) => {
				for (const entry of kept) if (entry.startsWith(`${sessionId}/`)) kept.delete(entry);
			},
		});
		setGuestApprovalStore(store());
		const asked = owner();
		const call = install();
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		const first = call("chat", "c1", "ls");
		await answer(asked, 0, "guest");
		expect(await first).toBeUndefined();
		expect([...kept]).toEqual(["chat/p1"]);

		clearGuestDrivers("chat");
		setGuestApprovalStore(null);
		setGuestApprovalStore(store());
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		expect(await call("chat", "c2", "ls")).toBeUndefined();
		expect(asked).toHaveLength(1);

		forgetGuestChat("chat");
		expect(kept.size).toBe(0);
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		const again = call("chat", "c3", "ls");
		await answer(asked, 1, "once");
		expect(await again).toBeUndefined();
	});

	test("a delegated child's call follows the chat it works for, and asks there", async () => {
		const asked = owner();
		const call = install();
		setGuestRootResolver((sessionId) => (sessionId === "child" ? "chat" : sessionId));
		noteGuestDriver("chat", { personId: "p1", name: "Misha" });
		const child = call("child", "child-call", "rm -rf build");
		const request = await answer(asked, 0, "once");
		expect(request).toMatchObject({ sessionId: "chat", toolCallId: "child-call" });
		expect(await child).toBeUndefined();
		expect(await call("other", "o1", "ls")).toBeUndefined();
	});
});
