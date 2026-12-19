import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type ExtensionFactory, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { ChildHandle, RunOutcome } from "pi-delegation";
import { isCapabilityProfile } from "./profile";

export interface IsolationRequest {
	parentSessionId: string;
	parentCwd: string;
	roleName: string;
	signal?: AbortSignal;
	/** Spawns that share a key (one tool batch of one spawner) start from one snapshot of its workspace. */
	baseKey?: string;
}

/** An isolated child's own workspace, prepared before the child exists. */
export interface IsolatedWorkspace {
	readonly cwd: string;
	/** Called once, when the child exists. */
	bind(childSessionId: string): void;
	/** At the end of each run; the note is appended to the report the spawner reads. */
	settle(outcome: RunOutcome): Promise<string | undefined>;
	/** The child was never created (or creation failed): remove what `prepare` made. */
	abandon(): Promise<void>;
	/** Before a resume: a refusal when the child may not run again (its changes were applied), else the workspace is in use again. */
	resume?(): string | undefined;
}

export interface AgentApplyRequest {
	spawnerSessionId: string;
	childSessionId: string;
}

/**
 * The embedder's isolated workspaces; without one, `access: "isolated"` is refused. With
 * `applyForAgent`, a top-level chat gets `apply_subagent_changes` while `agentMayApply()` answers true
 * (read at session start and after each turn); the provider applies only clean changes, its text the result.
 */
export interface IsolationProvider {
	prepare(request: IsolationRequest): Promise<IsolatedWorkspace>;
	agentMayApply?(): boolean;
	applyForAgent?(request: AgentApplyRequest): Promise<string>;
}

export const APPLY_CHANGES_TOOL = "apply_subagent_changes";

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function realish(path: string): string {
	const missing: string[] = [];
	let cursor = path;
	while (!lstatSync(cursor, { throwIfNoEntry: false })) {
		const parent = dirname(cursor);
		if (parent === cursor) return path;
		missing.unshift(basename(cursor));
		cursor = parent;
	}
	try {
		return join(realpathSync(cursor), ...missing);
	} catch {
		return path;
	}
}

function target(path: string, cwd: string): string {
	const bare = path.startsWith("@") ? path.slice(1) : path;
	if (bare === "~") return homedir();
	if (bare.startsWith("~/")) return join(homedir(), bare.slice(2));
	return resolve(cwd, bare);
}

/** Whether `path`, as the edit and write tools resolve it, lands inside `cwd` (links followed). */
export function writesInside(path: string, cwd: string): boolean {
	return inside(realish(cwd), realish(target(path, cwd)));
}

function isolationError(path: string, cwd: string): string {
	return `Blocked: you work in your own worktree (${cwd}) and may change files only there; ${path} is outside it. Do not retry with this path; use a path inside your worktree.`;
}

/** A tool-less `tool_call` hook: an isolated child's edit and write stay inside its own cwd. */
export function createIsolationGuard(
	findChild: (sessionId: string) => ChildHandle | undefined,
): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", (event, ctx) => {
			const path =
				isToolCallEventType("edit", event) || isToolCallEventType("write", event)
					? event.input.path
					: undefined;
			if (path === undefined) return undefined;
			const profile = findChild(ctx.sessionManager.getSessionId())?.record.info.profile;
			if (!isCapabilityProfile(profile) || profile.access !== "isolated") return undefined;
			if (typeof path === "string" && writesInside(path, ctx.cwd)) return undefined;
			return { block: true, reason: isolationError(String(path), ctx.cwd) };
		});
	};
}
