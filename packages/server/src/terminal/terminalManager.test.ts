import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Workspace, WS_CHANNELS } from "@thinkrail/contracts";
import { removeTree } from "@thinkrail/shared/removeTree";
import { saveTerminalSessions, saveWorkspaces } from "../persistence";
import {
	attachTerminal,
	closeTerminalTab,
	closeWorkspaceTerminals,
	listTerminals,
	persistTerminalSessions,
	reserveTerminal,
	resetTerminalState,
	resizeTerminal,
	reviveTerminalSessions,
	setTerminalPublisher,
	setTerminalTabsPublisher,
	terminalCwds,
	writeTerminal,
} from "./terminalManager";

interface PublishedFrame {
	clientKey: string;
	channel: string;
	data: unknown;
}

const WS = "ws-1";
// An external, real child process on every platform (PowerShell's `sleep` alias runs in-process; see terminal/SPEC.md).
const BUSY_LOOP_COMMAND = process.platform === "win32" ? "ping -n 30 127.0.0.1" : "sleep 30";
const TERMINAL_CONDITION_TIMEOUT_MS = 15_000;
const TERMINAL_TEST_TIMEOUT_MS = TERMINAL_CONDITION_TIMEOUT_MS * 3 + 5_000;
let dataDir: string;
const savedDataDir = process.env.THINKRAIL_DATA_DIR;
const savedShellEnv = Object.fromEntries(
	["HOME", "ZDOTDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "HISTFILE", "HISTSIZE"].map((name) => [
		name,
		process.env[name],
	]),
);

let pushed: PublishedFrame[] = [];
const terminalFrameSignals = new Set<() => void>();

function isPushForTerminal(data: unknown, id: string): data is { id: string } {
	return (
		typeof data === "object" &&
		data !== null &&
		"id" in data &&
		typeof data.id === "string" &&
		data.id === id
	);
}

function terminalOutput(id: string): string {
	return pushed.reduce((output, frame) => {
		if (
			frame.channel !== WS_CHANNELS.terminalData ||
			!isPushForTerminal(frame.data, id) ||
			!("data" in frame.data) ||
			typeof frame.data.data !== "string"
		) {
			return output;
		}
		return output + frame.data.data;
	}, "");
}

function waitForTerminalCondition(
	id: string,
	description: string,
	ready: () => boolean,
): Promise<void> {
	if (ready()) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const signal = () => {
			if (!ready()) return;
			clearTimeout(timeout);
			terminalFrameSignals.delete(signal);
			resolve();
		};
		const timeout = setTimeout(() => {
			terminalFrameSignals.delete(signal);
			reject(
				new Error(
					`Timed out after ${TERMINAL_CONDITION_TIMEOUT_MS}ms waiting for ${description} for terminal ${id}`,
				),
			);
		}, TERMINAL_CONDITION_TIMEOUT_MS);
		terminalFrameSignals.add(signal);
		signal();
	});
}

function waitForTerminalOutput(id: string, marker?: string): Promise<void> {
	const description = marker === undefined ? "initial output" : `output containing ${marker}`;
	return waitForTerminalCondition(id, description, () => {
		const output = terminalOutput(id);
		return marker === undefined ? output.length > 0 : output.includes(marker);
	});
}

function waitForTerminalExit(id: string): Promise<void> {
	return waitForTerminalCondition(id, "exit", () =>
		pushed.some(
			(frame) => frame.channel === WS_CHANNELS.terminalExit && isPushForTerminal(frame.data, id),
		),
	);
}

async function printTerminalMarker(
	id: string,
	markerSuffix: string,
	clientKey: string,
): Promise<string> {
	await waitForTerminalOutput(id);
	const marker = `TR_${markerSuffix}`;
	writeTerminal(id, `printf 'TR_%s\\n' '${markerSuffix}'\r`, clientKey);
	await waitForTerminalOutput(id, marker);
	return marker;
}

async function exitTerminalWithMarker(
	id: string,
	markerSuffix: string,
	clientKey: string,
): Promise<string> {
	const marker = await printTerminalMarker(id, markerSuffix, clientKey);
	writeTerminal(id, "exit\r", clientKey);
	await waitForTerminalExit(id);
	return marker;
}

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "trpi-terminal-test-"));
	process.env.THINKRAIL_DATA_DIR = dataDir;
	// Shells find rc files and history via HOME, ZDOTDIR, XDG dirs or an exported HISTFILE; keep all in dataDir.
	Object.assign(process.env, {
		HOME: dataDir,
		ZDOTDIR: dataDir,
		XDG_CONFIG_HOME: dataDir,
		XDG_DATA_HOME: dataDir,
		HISTFILE: join(dataDir, ".test_history"),
		HISTSIZE: "0",
	});
	// Without these stubs zsh-newuser-install swallows the first key and fish 3 builds completions in the background.
	writeFileSync(join(dataDir, ".zshenv"), "");
	mkdirSync(join(dataDir, "fish", "generated_completions"), { recursive: true });
	const worktreePath = join(dataDir, "worktree");
	mkdirSync(worktreePath);
	saveWorkspaces([{ id: WS, worktreePath } as Workspace]);
	pushed = [];
	terminalFrameSignals.clear();
	setTerminalPublisher((clientKey, channel, data) => {
		pushed.push({ clientKey, channel, data });
		for (const signal of terminalFrameSignals) signal();
		return "delivered";
	});
});

afterEach(() => {
	resetTerminalState();
	setTerminalPublisher(() => "unavailable");
	setTerminalTabsPublisher(() => {});
	// Windows releases a just-killed pty's cwd handle asynchronously; see shared/SPEC.md's removeTree.
	removeTree(dataDir);
	if (savedDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = savedDataDir;
	for (const [name, value] of Object.entries(savedShellEnv)) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
});

test("a shell spawn failure is actionable and preserves replay for retry", () => {
	const savedShell = process.env.SHELL;
	saveTerminalSessions({
		[WS]: [{ tabKey: "tab-a", title: "Terminal", recorded: "remembered output" }],
	});
	reviveTerminalSessions();
	process.env.SHELL = join(dataDir, "missing-shell");
	try {
		expect(() => attachTerminal(WS, "tab-a", "client-1")).toThrow(
			"Couldn’t start the shell configured by SHELL",
		);
		expect(listTerminals(WS)).toEqual([{ tabKey: "tab-a", title: "Terminal" }]);
		expect(pushed).toEqual([]);
	} finally {
		if (savedShell === undefined) delete process.env.SHELL;
		else process.env.SHELL = savedShell;
	}

	const retried = attachTerminal(WS, "tab-a", "client-1");
	expect(retried.created).toBe(true);
	expect(retried.replay).toContain("remembered output");
});

test("attaching twice to a tab returns the SAME shell", () => {
	const first = attachTerminal(WS, "tab-a", "client-1");
	const second = attachTerminal(WS, "tab-a", "client-1");

	expect(first.created).toBe(true);
	expect(second.created).toBe(false);
	expect(second.id).toBe(first.id);
});

test("re-entering after the view went away adopts the shell instead of spawning a second one", () => {
	const original = attachTerminal(WS, "tab-a", "client-1");
	const afterLeaving = attachTerminal(WS, "tab-a", "client-1");
	const afterLeavingAgain = attachTerminal(WS, "tab-a", "client-1");

	expect(afterLeaving.id).toBe(original.id);
	expect(afterLeavingAgain.id).toBe(original.id);
	expect(listTerminals(WS)).toHaveLength(1);
});

test("concurrent attaches on one tab cannot both spawn", () => {
	const results = [1, 2, 3, 4].map(() => attachTerminal(WS, "tab-a", "client-1"));

	expect(new Set(results.map((r) => r.id)).size).toBe(1);
	expect(results.filter((r) => r.created)).toHaveLength(1);
});

test("different tabs get different shells", () => {
	const a = attachTerminal(WS, "tab-a", "client-1");
	const b = attachTerminal(WS, "tab-b", "client-1");

	expect(b.id).not.toBe(a.id);
	expect(listTerminals(WS).map((t) => t.tabKey)).toEqual(["tab-a", "tab-b"]);
});

test("a second client takes the tab over and the first is told", () => {
	attachTerminal(WS, "tab-a", "client-1");
	pushed = [];

	const taken = attachTerminal(WS, "tab-a", "client-2");

	expect(taken.created).toBe(false);
	const detached = pushed.filter((frame) => frame.channel === "terminal.detached");
	expect(detached).toHaveLength(1);
	expect(detached[0]?.clientKey).toBe("client-1");
	expect(detached[0]?.data).toEqual({ workspaceId: WS, tabKey: "tab-a" });
});

test("re-attaching as the same client does not announce a takeover", () => {
	attachTerminal(WS, "tab-a", "client-1");
	pushed = [];

	attachTerminal(WS, "tab-a", "client-1");

	expect(pushed.filter((frame) => frame.channel === "terminal.detached")).toHaveLength(0);
});

test("reserving a tab persists catalog membership without starting its shell", () => {
	const seen: unknown[] = [];
	setTerminalTabsPublisher((workspaceId, tabs) => seen.push({ workspaceId, tabs }));

	expect(reserveTerminal(WS, "tab-a", "Reserved")).toEqual({
		tabKey: "tab-a",
		title: "Reserved",
	});
	expect(reserveTerminal(WS, "tab-a", "Ignored rename")).toEqual({
		tabKey: "tab-a",
		title: "Reserved",
	});
	expect(listTerminals(WS)).toEqual([{ tabKey: "tab-a", title: "Reserved" }]);
	expect(seen).toEqual([{ workspaceId: WS, tabs: [{ tabKey: "tab-a", title: "Reserved" }] }]);
	expect(attachTerminal(WS, "tab-a", "client-1").created).toBe(true);

	resetTerminalState();
	reviveTerminalSessions();
	expect(listTerminals(WS)).toEqual([{ tabKey: "tab-a", title: "Reserved" }]);
});

test("a failed reservation persistence rolls back without publishing membership", () => {
	const seen: unknown[] = [];
	setTerminalTabsPublisher((workspaceId, tabs) => seen.push({ workspaceId, tabs }));
	mkdirSync(join(dataDir, "terminals.json"));

	expect(() => reserveTerminal(WS, "tab-a", "Reserved")).toThrow();
	expect(listTerminals(WS)).toEqual([]);
	expect(seen).toEqual([]);
});

test("reservations and attachments reject malformed or excessive catalog entries", () => {
	expect(() => reserveTerminal(WS, "", "Terminal")).toThrow("Invalid terminal tab key");
	expect(() => reserveTerminal(WS, "x".repeat(501), "Terminal")).toThrow(
		"Invalid terminal tab key",
	);
	expect(() => reserveTerminal(WS, "tab-a", "")).toThrow("Invalid terminal title");
	expect(() => reserveTerminal(WS, "tab-a", "x".repeat(1001))).toThrow("Invalid terminal title");
	expect(() => attachTerminal(WS, "", "client-1")).toThrow("Invalid terminal tab key");
	expect(() => attachTerminal(WS, "tab-a", "client-1", { title: "" })).toThrow(
		"Invalid terminal title",
	);
	for (let index = 0; index < 256; index += 1) {
		reserveTerminal(WS, `tab-${index}`, `Terminal ${index}`);
	}
	expect(() => reserveTerminal(WS, "tab-over-limit", "Terminal")).toThrow(
		"Terminal tabs are limited to 256 per workspace",
	);
	expect(() => attachTerminal(WS, "tab-over-limit", "client-1")).toThrow(
		"Terminal tabs are limited to 256 per workspace",
	);
});

test("terminal input and grid reject malformed values before reaching the PTY", () => {
	for (const data of [42, [104, 105], { text: "hi" }]) {
		expect(() => writeTerminal("missing", data as unknown as string, "client-1")).toThrow(
			"Invalid terminal input",
		);
	}
	for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "80", 32_768]) {
		const size = bad as unknown as number;
		expect(() => resizeTerminal("missing", size, 24, "client-1")).toThrow("Invalid terminal size");
		expect(() => resizeTerminal("missing", 80, size, "client-1")).toThrow("Invalid terminal size");
		expect(() => attachTerminal(WS, "tab-a", "client-1", { cols: size })).toThrow(
			"Invalid terminal size",
		);
		expect(() => attachTerminal(WS, "tab-a", "client-1", { rows: size })).toThrow(
			"Invalid terminal size",
		);
	}
	expect(listTerminals(WS)).toEqual([]);
	expect(() => writeTerminal("missing", "", "client-1")).not.toThrow();
	expect(() => writeTerminal("missing", "echo hi\r", "client-1")).not.toThrow();
	expect(() => resizeTerminal("missing", 1, 1, "client-1")).not.toThrow();
	expect(() => resizeTerminal("missing", 32_767, 32_767, "client-1")).not.toThrow();
});

test("revival bounds the catalog and sanitizes durable identities", () => {
	saveTerminalSessions({
		[WS]: [
			{ tabKey: "", title: "Dropped" },
			{ tabKey: "x".repeat(501), title: "Dropped" },
			{ tabKey: "kept", title: "" },
		],
	});
	reviveTerminalSessions();
	expect(listTerminals(WS)).toEqual([{ tabKey: "kept", title: "Terminal" }]);

	resetTerminalState();
	saveTerminalSessions({
		[WS]: Array.from({ length: 300 }, (_, index) => ({
			tabKey: `tab-${index}`,
			title: `Terminal ${index}`,
		})),
	});
	reviveTerminalSessions();
	expect(listTerminals(WS)).toHaveLength(256);
	expect(listTerminals(WS).at(-1)?.tabKey).toBe("tab-255");
});

test("the tab list is the host's, in creation order", () => {
	attachTerminal(WS, "tab-a", "client-1", { title: "One" });
	attachTerminal(WS, "tab-b", "client-1", { title: "Two" });

	expect(listTerminals(WS)).toEqual([
		{ tabKey: "tab-a", title: "One" },
		{ tabKey: "tab-b", title: "Two" },
	]);
});

test(
	"closing a tab removes it and reports closed",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await printTerminalMarker(attached.id, "IDLE", "client-1");

		expect(closeTerminalTab(WS, "tab-a")).toEqual({ closed: true, busy: false });
		expect(listTerminals(WS)).toHaveLength(0);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test("an unknown terminal names no working directories", () => {
	expect(terminalCwds("never-existed", "client-1")).toBeNull();
});

test(
	"only the attached client may ask for a terminal's working directories",
	async () => {
		const attached = attachTerminal(WS, "tab-cwd-owner", "client-1");
		expect(terminalCwds(attached.id, "client-1")?.workspaceId).toBe(WS);
		expect(terminalCwds(attached.id, "client-2")).toBeNull();
		attachTerminal(WS, "tab-cwd-owner", "client-2");
		expect(terminalCwds(attached.id, "client-1")).toBeNull();
		expect(terminalCwds(attached.id, "client-2")?.workspaceId).toBe(WS);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

const unixTerminalTest = process.platform === "win32" ? test.skip : test;

unixTerminalTest(
	"a terminal names the directory its shell moved to, with its workspace",
	async () => {
		const sub = join(dataDir, "worktree", "sub");
		mkdirSync(sub);
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await waitForTerminalOutput(attached.id);
		writeTerminal(attached.id, "cd sub && printf 'TR_%s\\n' MOVED\r", "client-1");
		await waitForTerminalOutput(attached.id, "TR_MOVED");
		const expected = realpathSync(sub);
		const terminal = terminalCwds(attached.id, "client-1");
		expect(terminal?.workspaceId).toBe(WS);
		const deadline = Date.now() + TERMINAL_CONDITION_TIMEOUT_MS;
		let cwds = (await terminal?.cwds()) ?? [];
		while (!cwds.includes(expected) && Date.now() < deadline) {
			await Bun.sleep(100);
			cwds = (await terminal?.cwds()) ?? [];
		}
		expect(cwds[0]).toBe(expected);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test("closing an unknown tab is not an error and not busy", () => {
	expect(closeTerminalTab(WS, "never-existed")).toEqual({ closed: false, busy: false });
});

test(
	"a shell with something running refuses to close until forced",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		expect(attached.created).toBe(true);
		await waitForTerminalOutput(attached.id);
		writeTerminal(attached.id, `echo TR_BUSY && ${BUSY_LOOP_COMMAND}\r`, "client-1");
		await waitForTerminalOutput(attached.id, "TR_BUSY");
		await Bun.sleep(300);

		const refused = closeTerminalTab(WS, "tab-a");
		expect(refused).toEqual({ closed: false, busy: true });
		expect(listTerminals(WS)).toHaveLength(1);

		expect(closeTerminalTab(WS, "tab-a", true)).toEqual({ closed: true, busy: false });
		expect(listTerminals(WS)).toHaveLength(0);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"a host restart gives the tabs back with fresh shells showing the old output",
	async () => {
		const first = attachTerminal(WS, "tab-a", "client-1", { title: "Kept" });
		const marker = await printTerminalMarker(first.id, "KEPT", "client-1");
		persistTerminalSessions();
		resetTerminalState();

		expect(listTerminals(WS)).toHaveLength(0);
		reviveTerminalSessions();
		expect(listTerminals(WS)).toEqual([{ tabKey: "tab-a", title: "Kept" }]);

		const revived = attachTerminal(WS, "tab-a", "client-1");
		expect(revived.created).toBe(true);
		expect(revived.id).not.toBe(first.id);
		expect(revived.replay ?? "").toContain(marker);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"a revived recording is served once, not to every later attach",
	async () => {
		const first = attachTerminal(WS, "tab-a", "client-1");
		const marker = await printTerminalMarker(first.id, "SERVED_ONCE", "client-1");
		persistTerminalSessions();
		resetTerminalState();
		reviveTerminalSessions();

		const revived = attachTerminal(WS, "tab-a", "client-1");
		closeTerminalTab(WS, "tab-a", true);
		const fresh = attachTerminal(WS, "tab-a", "client-1");

		expect(revived.replay ?? "").toContain(marker);
		expect(fresh.replay ?? "").toBe("");
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test("persisting writes nothing for a workspace whose tabs were all closed", () => {
	attachTerminal(WS, "tab-a", "client-1");
	closeTerminalTab(WS, "tab-a", true);
	persistTerminalSessions();
	resetTerminalState();
	reviveTerminalSessions();

	expect(listTerminals(WS)).toHaveLength(0);
});

test(
	"only the attached client may drive a terminal",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await waitForTerminalOutput(attached.id);

		attachTerminal(WS, "tab-a", "client-2");
		expect(writeTerminal(attached.id, "printf 'TR_%s\\n' FROM_DISPLACED\r", "client-1")).toBeNull();
		resizeTerminal(attached.id, 5, 2, "client-1");
		writeTerminal(attached.id, "printf 'TR_%s\\n' SYNC\r", "client-2");
		await waitForTerminalOutput(attached.id, "TR_SYNC");
		expect(terminalOutput(attached.id)).not.toContain("FROM_DISPLACED");

		attachTerminal(WS, "tab-a", "client-1");
		expect(writeTerminal(attached.id, "printf 'TR_%s\\n' RECLAIMED\r", "client-1")).toBe(WS);
		await waitForTerminalOutput(attached.id, "TR_RECLAIMED");
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"a write the host's admit guard refuses never reaches the shell",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await waitForTerminalOutput(attached.id);
		const refuse = (workspaceId: string) => {
			throw new Error(`refused ${workspaceId}`);
		};
		expect(() =>
			writeTerminal(attached.id, "printf 'TR_%s\\n' REFUSED\r", "client-1", refuse),
		).toThrow(`refused ${WS}`);
		expect(writeTerminal(attached.id, "printf 'TR_%s\\n' ADMITTED\r", "client-1", () => {})).toBe(
			WS,
		);
		await waitForTerminalOutput(attached.id, "TR_ADMITTED");
		expect(terminalOutput(attached.id)).not.toContain("REFUSED");
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test("opening and closing a tab broadcasts the new list", () => {
	const seen: unknown[] = [];
	setTerminalTabsPublisher((workspaceId, tabs) => seen.push({ workspaceId, tabs }));

	attachTerminal(WS, "tab-a", "client-1", { title: "One" });
	attachTerminal(WS, "tab-a", "client-1");
	expect(seen).toEqual([{ workspaceId: WS, tabs: [{ tabKey: "tab-a", title: "One" }] }]);

	closeTerminalTab(WS, "tab-a", true);
	expect(seen.at(-1)).toEqual({ workspaceId: WS, tabs: [] });
});

test(
	"a displaced client that tries to type is told it is displaced",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await waitForTerminalOutput(attached.id);
		attachTerminal(WS, "tab-a", "client-2");
		pushed = [];

		writeTerminal(attached.id, "echo TR_LOST_NOTICE\r", "client-1");

		const told = pushed.filter((frame) => frame.channel === "terminal.detached");
		expect(told).toHaveLength(1);
		expect(told[0]?.clientKey).toBe("client-1");
		expect(told[0]?.data).toEqual({ workspaceId: WS, tabKey: "tab-a" });
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"the attached client is not told it is displaced",
	async () => {
		const attached = attachTerminal(WS, "tab-a", "client-1");
		await waitForTerminalOutput(attached.id);
		pushed = [];

		writeTerminal(attached.id, "echo TR_FINE\r", "client-1");
		resizeTerminal(attached.id, 100, 30, "client-1");

		expect(pushed.filter((frame) => frame.channel === "terminal.detached")).toHaveLength(0);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test.skipIf(process.platform === "win32")(
	"a shell runs as the real user with the host's pi folder, without the launching terminal's identity",
	async () => {
		const leaked = {
			LOGNAME: "root",
			TERM_PROGRAM: "Apple_Terminal",
			FORCE_COLOR: "0",
			PI_CODING_AGENT_DIR: "/configured/pi-agent",
		};
		const saved = Object.fromEntries(
			[...Object.keys(leaked), "USER"].map((name) => [name, process.env[name]]),
		);
		Object.assign(process.env, leaked);
		delete process.env.USER;
		try {
			const attached = attachTerminal(WS, "tab-a", "client-1");
			await waitForTerminalOutput(attached.id);
			writeTerminal(
				attached.id,
				`printf 'TR_%s=%s|%s|%s|%s|%s\\n' ENV "$(id -u "$LOGNAME")" "$(id -u "$USER")" "$TERM_PROGRAM" "\${FORCE_COLOR-unset}" "$PI_CODING_AGENT_DIR"\r`,
				"client-1",
			);
			const uid = process.getuid?.();
			await waitForTerminalOutput(
				attached.id,
				`TR_ENV=${uid}|${uid}|ThinkRail|unset|/configured/pi-agent`,
			);
		} finally {
			for (const [name, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"a tab keeps its last screen when its shell exits on its own",
	async () => {
		const first = attachTerminal(WS, "tab-a", "client-1");
		const marker = await exitTerminalWithMarker(first.id, "BEFORE_CRASH", "client-1");

		expect(listTerminals(WS)).toHaveLength(1);
		const next = attachTerminal(WS, "tab-a", "client-1");
		expect(next.created).toBe(true);
		expect(next.replay ?? "").toContain(marker);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

test(
	"a dead tab's last screen survives a host restart",
	async () => {
		const first = attachTerminal(WS, "tab-a", "client-1");
		const marker = await exitTerminalWithMarker(first.id, "LAST_WORDS", "client-1");

		persistTerminalSessions();
		resetTerminalState();
		reviveTerminalSessions();

		expect(attachTerminal(WS, "tab-a", "client-1").replay ?? "").toContain(marker);
	},
	TERMINAL_TEST_TIMEOUT_MS,
);

describe("membership survives an ungraceful exit", () => {
	test("a tab closed before a crash does not come back", () => {
		attachTerminal(WS, "tab-a", "client-1");
		closeTerminalTab(WS, "tab-a", true);

		resetTerminalState();
		reviveTerminalSessions();

		expect(listTerminals(WS)).toHaveLength(0);
	});

	test("a tab opened before a crash is still there", () => {
		attachTerminal(WS, "tab-a", "client-1", { title: "Survivor" });

		resetTerminalState();
		reviveTerminalSessions();

		expect(listTerminals(WS)).toEqual([{ tabKey: "tab-a", title: "Survivor" }]);
	});

	test("archiving a workspace before a crash takes its tabs with it", () => {
		attachTerminal(WS, "tab-a", "client-1");
		closeWorkspaceTerminals(WS);

		resetTerminalState();
		reviveTerminalSessions();

		expect(listTerminals(WS)).toHaveLength(0);
	});
});
