const compiled = new Map<string, RegExp>();

function escaped(char: string): string {
	return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

function normalized(glob: string): string {
	const bare = glob.trim().replace(/^\.\//, "");
	return bare.endsWith("/") ? `${bare}**` : bare;
}

export function hasWildcard(glob: string): boolean {
	return /[*?]/.test(glob);
}

function compile(glob: string): RegExp {
	let source = "";
	for (let index = 0; index < glob.length; index++) {
		const char = glob[index] ?? "";
		if (char === "?") source += "[^/]";
		else if (char !== "*") source += escaped(char);
		else if (glob[index + 1] !== "*") source += "[^/]*";
		else {
			const atSegmentStart = index === 0 || glob[index - 1] === "/";
			const next = glob[index + 2];
			index++;
			if (atSegmentStart && next === "/") {
				source += "(?:.*/)?";
				index++;
			} else source += atSegmentStart && next === undefined ? ".*" : "[^/]*";
		}
	}
	return new RegExp(`^${source}$`);
}

/**
 * Whether a workspace-relative path (`/`-separated) matches a glob: `**` spans folders, `*` and `?` stay
 * within one, a trailing `/` owns a folder, and a glob without wildcards owns that path and everything
 * below it.
 */
export function matchesGlob(glob: string, path: string): boolean {
	const pattern = normalized(glob);
	if (!hasWildcard(pattern)) return path === pattern || path.startsWith(`${pattern}/`);
	let regex = compiled.get(pattern);
	if (!regex) {
		regex = compile(pattern);
		if (compiled.size > 512) compiled.clear();
		compiled.set(pattern, regex);
	}
	return regex.test(path);
}

export function ownsPath(owns: readonly string[], path: string): boolean {
	return owns.some((glob) => matchesGlob(glob, path));
}

/** Why a glob cannot describe files of the workspace; undefined when it can. */
export function globProblem(glob: string): string | undefined {
	const pattern = normalized(glob);
	if (pattern === "" || pattern === "**") return `"${glob}" would own the whole workspace`;
	if (/^([/~]|[A-Za-z]:)/.test(pattern)) return `"${glob}" is not relative to the workspace`;
	if (pattern.includes("\\")) return `"${glob}" uses "\\"; separate folders with "/"`;
	if (/[[\]{}]/.test(pattern))
		return `"${glob}" uses brackets or braces; only **, * and ? are supported`;
	if (pattern.split("/").some((segment) => segment === ".." || segment === "."))
		return `"${glob}" leaves the workspace or uses "."`;
	return undefined;
}
