import type { RepeatPick } from "@thinkrail/contracts";

/** A SKILL.md: pi's frontmatter (`name`, `description`, JSON-quoted — always valid YAML) and the body. */
export function assembleSkill(name: string, description: string, body: string): string {
	return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description.trim())}\n---\n\n${body.trim()}\n`;
}

/** The command a saved skill or template runs as, with the draft's variable parts as its arguments. */
export function savedCommand(
	kind: RepeatPick,
	name: string,
	variables: readonly string[],
): string | null {
	if (kind === "rule") return null;
	const head = kind === "skill" ? `/skill:${name}` : `/${name}`;
	return variables.length > 0 ? `${head} ${variables.join(" ")}` : head;
}

export function joinPath(dir: string, ...parts: string[]): string {
	const separator = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
	return [dir.replace(/[\\/]+$/, ""), ...parts].join(separator);
}

export function baseName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}
