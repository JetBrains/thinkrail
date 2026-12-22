import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { PackageSource } from "@earendil-works/pi-coding-agent";
import type { PiPackageScope, PiPackageSourceKind } from "@thinkrail/contracts";
import { resolvePiPath } from "../../piPaths";

export const BUILTIN_PREFIX = "builtin:";

/** pi's own rule: a `git:` prefix or a `scheme://` URL is git; `npm:` is npm; anything else is a local path. */
export function piPackageSourceKind(source: string): PiPackageSourceKind {
	const trimmed = source.trim();
	if (trimmed.startsWith("npm:")) return "npm";
	if (trimmed.startsWith("git:") || /^(https?|ssh|git):\/\//i.test(trimmed)) return "git";
	return "local";
}

export function npmPackageName(spec: string): string {
	const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
	return match?.[1] ?? spec;
}

/** pi's `resolvePath` rule for a local source: trim, expand `~`, decode a `file://` URL, resolve against the base. */
export function resolveLocalSource(input: string, baseDir: string): string {
	return resolvePiPath(input.trim(), baseDir, process.env.HOME || homedir());
}

/** pi's private `getResourcePathKey`: synthetic paths as-is, files by realpath (else as given), case-folded on Windows. */
export function piResourcePathKey(path: string): string {
	if (path.startsWith(BUILTIN_PREFIX) || path.startsWith("<")) return path;
	let canonical = path;
	try {
		canonical = realpathSync(path);
	} catch {}
	return process.platform === "win32"
		? win32.resolve(canonical).toLowerCase()
		: posix.resolve(canonical);
}

/** pi's offline switch (`PI_OFFLINE` ∈ 1 | true | yes), which pi does not export. */
export function isOfflineMode(): boolean {
	const value = process.env.PI_OFFLINE?.toLowerCase();
	return value === "1" || value === "true" || value === "yes";
}

/** The directory a scope's declared local sources are relative to: the folder of its settings file. */
export function settingsBaseDir(
	cwd: string | undefined,
	agentDir: string,
	scope: PiPackageScope,
): string {
	return scope === "project" && cwd ? join(cwd, ".pi") : agentDir;
}

/** `host/owner/repo` without ref, `.git` or credentials; the ref is the first `@` (or `#`) inside the path. */
function gitHostAndPath(source: string): string {
	const url = source.startsWith("git:") ? source.slice(4).trim() : source.trim();
	let host = "";
	let path = "";
	const scp = url.match(/^git@([^:]+):(.+)$/);
	const shorthand = url.match(/^([a-z]+):([^/].*)$/i);
	const shorthandHost = shorthand
		? HOSTED_SHORTHANDS[shorthand[1]?.toLowerCase() ?? ""]
		: undefined;
	if (shorthandHost && shorthand) {
		host = shorthandHost;
		path = shorthand[2] ?? "";
	} else if (scp) {
		host = scp[1] ?? "";
		path = scp[2] ?? "";
	} else if (url.includes("://")) {
		try {
			const parsed = new URL(url);
			host = parsed.hostname;
			path = parsed.pathname.replace(/^\/+/, "");
		} catch {
			return url;
		}
	} else {
		const slash = url.indexOf("/");
		if (slash < 0) return url;
		host = url.slice(0, slash);
		path = url.slice(slash + 1);
	}
	const ref = path.search(/[@#]/);
	if (ref >= 0) path = path.slice(0, ref);
	return `${host.toLowerCase()}/${path.replace(/\/+$/, "").replace(/\.git$/, "")}`;
}

/** pi's private `getPackageIdentity` rule: npm by name, git by host/path without ref, local by absolute path. */
const HOSTED_SHORTHANDS: Readonly<Record<string, string>> = {
	github: "github.com",
	gitlab: "gitlab.com",
	bitbucket: "bitbucket.org",
	sourcehut: "git.sr.ht",
};

export function piPackageIdentity(source: string, resolveLocal: (path: string) => string): string {
	const kind = piPackageSourceKind(source);
	if (kind === "npm") return `npm:${npmPackageName(source.trim().slice(4).trim())}`;
	if (kind === "git") return `git:${gitHostAndPath(source)}`;
	return `local:${resolveLocal(source.trim())}`;
}

/** pi's own equivalence of two declarations: the key `dedupePackages` and the delta lookup use. */
export function piDeclarationIdentity(
	source: string,
	scope: PiPackageScope,
	cwd: string | undefined,
	agentDir: string,
): string {
	const baseDir = settingsBaseDir(cwd, agentDir, scope);
	return piPackageIdentity(source, (path) => resolveLocalSource(path, baseDir));
}

// The switch key: pi's identity, except that a repository's local package is keyed by the repository
// and its path inside the worktree, so every worktree of the project shares its switch like its npm
// and git declarations — and two unrelated repositories declaring `./tools` do not.
export function packageSourceIdentity(
	source: string,
	scope: PiPackageScope,
	cwd: string | undefined,
	agentDir: string,
): string {
	const baseDir = settingsBaseDir(cwd, agentDir, scope);
	return piPackageIdentity(source, (path) =>
		localSwitchPath(resolveLocalSource(path, baseDir), scope, cwd),
	);
}

function localSwitchPath(absolute: string, scope: PiPackageScope, cwd: string | undefined): string {
	if (scope !== "project" || cwd === undefined) return absolute;
	const inside = relative(resolve(cwd), absolute);
	return inside && !inside.startsWith("..") && !isAbsolute(inside)
		? `project:${repositoryRoot(cwd)}:${inside.split(sep).join("/")}`
		: absolute;
}

// Only for reading persisted switches. Never use this path to resolve or deduplicate declarations.
function legacyLocalSource(path: string, baseDir: string): string | undefined {
	if (/^file:\/\//i.test(path)) {
		try {
			return resolve(fileURLToPath(path));
		} catch {
			return undefined;
		}
	}
	if (path === "~") return homedir();
	if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
	return resolve(baseDir, path);
}

export function packageSwitchKeys(
	{ source, scope }: PackageDeclaration,
	disabled: ReadonlySet<string>,
	cwd: string | undefined,
	agentDir: string,
): string[] {
	const key = packageSourceIdentity(source, scope, cwd, agentDir);
	if (disabled.size === 0 || !key.startsWith("local:")) return [key];
	const previous = legacyLocalSource(source.trim(), settingsBaseDir(cwd, agentDir, scope));
	if (previous === undefined) return [key];
	const legacy = `local:${localSwitchPath(previous, scope, cwd)}`;
	return legacy !== key && disabled.has(legacy) ? [key, legacy] : [key];
}

const repositoryRoots = new Map<string, string>();

/**
 * The main worktree's path for a git checkout — what every linked worktree's `.git` file points back
 * to — read from the filesystem (`gitdir: …/.git/worktrees/<name>`), never by spawning git; a folder
 * that is not a checkout is its own root.
 */
export function repositoryRoot(cwd: string): string {
	const start = resolve(cwd);
	const cached = repositoryRoots.get(start);
	if (cached !== undefined) return cached;
	let dir = start;
	let root = start;
	for (;;) {
		const dotGit = join(dir, ".git");
		try {
			const stat = statSync(dotGit);
			if (stat.isDirectory()) {
				root = dir;
				break;
			}
			if (stat.isFile()) {
				const pointer = readFileSync(dotGit, "utf8")
					.match(/^gitdir:\s*(.+)$/m)?.[1]
					?.trim();
				if (pointer) {
					const gitDir = resolve(dir, pointer);
					const linked = gitDir.match(/^(.*)[\\/]worktrees[\\/][^\\/]+$/);
					root = dirname(linked ? (linked[1] ?? gitDir) : gitDir);
					break;
				}
			}
		} catch {}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	repositoryRoots.set(start, root);
	return root;
}

export interface PackageDeclaration {
	source: string;
	scope: PiPackageScope;
}

/**
 * The declarations the switch set turns off, closed over pi's equivalence: when any declaration of a
 * pi identity is switched off, every declaration of that identity is — hiding one alias must never let
 * pi load the package through another.
 */
export function disabledDeclarationIdentities(
	declarations: readonly PackageDeclaration[],
	disabled: ReadonlySet<string>,
	cwd: string | undefined,
	agentDir: string,
): ReadonlySet<string> {
	const off = new Set<string>();
	for (const declaration of declarations) {
		const keys = packageSwitchKeys(declaration, disabled, cwd, agentDir);
		if (keys.some((key) => disabled.has(key))) {
			off.add(piDeclarationIdentity(declaration.source, declaration.scope, cwd, agentDir));
		}
	}
	return off;
}

export function declarationsOf(
	packages: readonly PackageSource[] | undefined,
	scope: PiPackageScope,
): PackageDeclaration[] {
	return (packages ?? []).map((pkg) => ({
		source: typeof pkg === "string" ? pkg : pkg.source,
		scope,
	}));
}
