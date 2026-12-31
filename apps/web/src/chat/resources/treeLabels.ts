import type { Translator } from "@thinkrail/locales/react";

/** The Stop label of a row whose subtree runs more work; undefined when it stops only itself. */
export function subtreeStopLabel(
	t: Translator,
	name: string,
	live: { subagents: number; commands: number },
): string | undefined {
	if (live.subagents > 0 && live.commands > 0)
		return t("resources.tree.stopBoth", {
			name,
			subagents: t("resources.tree.subagents", { count: live.subagents }),
			commands: t("resources.tree.commands", { count: live.commands }),
		});
	if (live.subagents > 0) return t("resources.tree.stopSubagents", { name, count: live.subagents });
	if (live.commands > 0) return t("resources.tree.stopCommands", { name, count: live.commands });
	return undefined;
}
