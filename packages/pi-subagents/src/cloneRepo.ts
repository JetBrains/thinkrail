import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLONE_TOOL } from "./profile";

const MAX_URL_LENGTH = 2048;
const STALE_MS = 12 * 60 * 60_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const STDERR_LIMIT = 2000;

export function cloneRepoUrlViolation(url: string): string | undefined {
	if (url.length === 0 || url.length > MAX_URL_LENGTH) return "an empty or overlong URL";
	if (/[\s\\]/.test(url) || [...url].some((char) => char.charCodeAt(0) < 32))
		return "whitespace, a backslash or a control character";
	if (!url.startsWith("https://"))
		return "only https:// URLs can be cloned (no ssh, git, file or local paths)";
	if (url.includes("::")) return 'a "::" transport form';
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return "an unparseable URL";
	}
	if (parsed.protocol !== "https:" || !parsed.hostname) return "only https:// URLs can be cloned";
	if (parsed.username || parsed.password) return "credentials in the URL";
	if (parsed.search || parsed.hash) return "a query string or fragment";
	if (parsed.pathname.split("/").filter(Boolean).length === 0) return "no repository path";
	return undefined;
}

function repoFolder(url: string): string {
	const last = new URL(url).pathname.split("/").filter(Boolean).at(-1) ?? "";
	const name = last
		.replace(/\.git$/, "")
		.replace(/[^\w.-]/g, "_")
		.replace(/^\.+/, "");
	return name || "repo";
}

export type CloneRunner = (args: readonly string[], signal: AbortSignal) => Promise<void>;

function runGit(timeoutMs: number): CloneRunner {
	return (args, signal) =>
		new Promise((resolve, reject) => {
			const child = spawn("git", [...args], {
				stdio: ["ignore", "ignore", "pipe"],
				env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
			});
			let stderr = "";
			child.stderr.on("data", (chunk: Buffer) => {
				stderr = `${stderr}${chunk.toString()}`.slice(-STDERR_LIMIT);
			});
			const stop = () => child.kill("SIGTERM");
			const timer = setTimeout(stop, timeoutMs);
			signal.addEventListener("abort", stop, { once: true });
			child.on("error", reject);
			child.on("close", (code) => {
				clearTimeout(timer);
				signal.removeEventListener("abort", stop);
				if (code === 0) resolve();
				else
					reject(
						new Error(
							signal.aborted ? "clone cancelled" : stderr.trim() || `git exited with ${code}`,
						),
					);
			});
		});
}

export interface CloneRepoToolOptions {
	root?: string;
	timeoutMs?: number;
	run?: CloneRunner;
}

function sweepStale(root: string): void {
	let names: string[] = [];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	for (const name of names) {
		const path = join(root, name);
		try {
			if (Date.now() - statSync(path).mtimeMs > STALE_MS)
				rmSync(path, { recursive: true, force: true });
		} catch {}
	}
}

export function createCloneRepoTool(options: CloneRepoToolOptions = {}): ExtensionFactory {
	const root = options.root ?? join(tmpdir(), "pi-clone-repo");
	const run = options.run ?? runGit(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	return (pi) => {
		const owned = new Set<string>();
		pi.on("session_shutdown", () => {
			for (const dir of owned) rmSync(dir, { recursive: true, force: true });
			owned.clear();
		});
		pi.registerTool({
			name: CLONE_TOOL,
			label: "Clone repository",
			description:
				"Shallow-clone a repository from an https:// URL (default branch, no history) into a temporary folder and get its path, then read it with read/grep/find/ls. Use fetch_content for GitHub repositories first; this is for other hosts. Only plain https URLs work: no ssh, git@, file paths, credentials, options or query strings.",
			parameters: Type.Object({
				url: Type.String({ description: "The repository's https:// URL" }),
			}),
			async execute(_toolCallId, params, signal) {
				const violation = cloneRepoUrlViolation(params.url);
				if (violation)
					throw new Error(
						`Refused: clone_repo does not accept this URL (${violation}). Do not retry it; use a plain https:// repository URL or fetch_content.`,
					);
				mkdirSync(root, { recursive: true });
				sweepStale(root);
				const dir = mkdtempSync(join(root, "c-"));
				const dest = join(dir, repoFolder(params.url));
				try {
					await run(
						[
							"-c",
							"protocol.allow=never",
							"-c",
							"protocol.https.allow=always",
							"clone",
							"--depth=1",
							"--single-branch",
							"--no-tags",
							"--quiet",
							"--",
							params.url,
							dest,
						],
						signal ?? new AbortController().signal,
					);
				} catch (error) {
					rmSync(dir, { recursive: true, force: true });
					throw new Error(
						`Could not clone ${params.url}: ${error instanceof Error ? error.message : String(error)}`,
					);
				}
				owned.add(dir);
				return {
					content: [
						{
							type: "text",
							text: `Cloned ${params.url} (shallow, default branch) into ${dest}. Read it there with read, grep, find and ls; it is removed later.`,
						},
					],
					details: { path: dest, url: params.url },
				};
			},
		});
	};
}
