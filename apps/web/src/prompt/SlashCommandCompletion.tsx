import {
	matchFields,
	parseMatchTerms,
	type SlashCommandInfo,
	type TemplateInfo,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useEffect, useRef, useState } from "react";

export type SlashCommandItem = Omit<SlashCommandInfo, "source"> & {
	source: SlashCommandInfo["source"] | "builtin";
};

const MAX_MATCHES = 8;

export async function slashCommandCatalogOrEmpty(
	load: () => Promise<SlashCommandInfo[]>,
): Promise<SlashCommandInfo[]> {
	try {
		return await load();
	} catch {
		return [];
	}
}

export function slashCommandQuery(value: string): string | null {
	return value.startsWith("/") && !/\s/.test(value) ? value.slice(1) : null;
}

const SKILL_PREFIX = "skill:";

export function matchSlashCommands<T extends SlashCommandItem>(
	value: string,
	commands: readonly T[],
): T[] {
	const query = slashCommandQuery(value);
	if (query === null) return [];
	const terms = parseMatchTerms(query);
	return commands
		.flatMap((command, index) => {
			const short = command.name.startsWith(SKILL_PREFIX)
				? command.name.slice(SKILL_PREFIX.length)
				: command.name;
			const match = matchFields(terms, [
				{ key: "name", text: short },
				{ key: "full", text: command.name, secondary: true },
			]);
			return match ? [{ command, index, tier: match.tier, score: match.score }] : [];
		})
		.sort((a, b) => a.tier - b.tier || b.score - a.score || a.index - b.index)
		.slice(0, MAX_MATCHES)
		.map(({ command }) => command);
}

export function selectedSlashCommandValue(command: SlashCommandItem): string {
	return `/${command.name} `;
}

export function templateToSlashCommand(template: TemplateInfo): SlashCommandInfo {
	return {
		name: template.name,
		...(template.description ? { description: template.description } : {}),
		source: "prompt",
		sourceInfo: {
			path: template.filePath,
			source: "local",
			scope: template.scope === "global" ? "user" : "project",
			origin: "top-level",
		},
	};
}

export type SlashCompletionKeyAction =
	| { type: "none" }
	| { type: "move"; index: number }
	| { type: "select"; index: number }
	| { type: "dismiss" };

export function slashCompletionKeyAction(
	key: string,
	open: boolean,
	activeIndex: number,
	matchCount: number,
): SlashCompletionKeyAction {
	if (!open || matchCount === 0) return { type: "none" };
	if (key === "ArrowDown") return { type: "move", index: (activeIndex + 1) % matchCount };
	if (key === "ArrowUp") {
		return { type: "move", index: (activeIndex - 1 + matchCount) % matchCount };
	}
	if (key === "Enter" || key === "Tab") return { type: "select", index: activeIndex };
	if (key === "Escape") return { type: "dismiss" };
	return { type: "none" };
}

interface CompletionKeyEvent {
	key: string;
	preventDefault: () => void;
	stopPropagation: () => void;
}

export function useSlashCommandCompletion<T extends SlashCommandItem>({
	value,
	commands,
	onSelect,
}: {
	value: string;
	commands: readonly T[];
	onSelect: (command: T) => void;
}) {
	const [activeIndex, setActiveIndex] = useState(0);
	const [dismissed, setDismissed] = useState(false);
	const query = slashCommandQuery(value);
	const matches = matchSlashCommands(value, commands);

	const resetSignal = JSON.stringify([query, commands.map((command) => command.name)]);
	const [lastResetSignal, setLastResetSignal] = useState(resetSignal);
	if (lastResetSignal !== resetSignal) {
		setLastResetSignal(resetSignal);
		setActiveIndex(0);
		setDismissed(false);
	}

	const open = !dismissed && query !== null && matches.length > 0;
	const visibleActiveIndex = Math.min(activeIndex, Math.max(0, matches.length - 1));

	const dismiss = () => setDismissed(true);

	const pick = (command: T) => {
		onSelect(command);
		dismiss();
	};

	const handleKeyDown = (event: CompletionKeyEvent): boolean => {
		const action = slashCompletionKeyAction(event.key, open, visibleActiveIndex, matches.length);
		if (action.type === "none") return false;
		event.preventDefault();
		event.stopPropagation();
		if (action.type === "move") setActiveIndex(action.index);
		if (action.type === "dismiss") dismiss();
		if (action.type === "select") {
			const command = matches[action.index];
			if (command) pick(command);
		}
		return true;
	};

	return { activeIndex: visibleActiveIndex, dismiss, handleKeyDown, matches, open, pick };
}

export function TemplateSlotHint({
	activeIndex,
	count,
	onNext,
	className,
}: {
	activeIndex: number;
	count: number;
	onNext: () => void;
	className?: string;
}) {
	const t = useT();
	return (
		<Button
			variant="outline"
			size="s"
			data-testid="slot-hint"
			onClick={onNext}
			className={cn("shadow-[var(--shadow-md)]", className)}
		>
			{t("prompt.slotHint.label", { index: activeIndex + 1, count })}
		</Button>
	);
}

export function SlashCommandMenu<T extends SlashCommandItem>({
	commands,
	activeIndex,
	onSelect,
	className,
	footer,
}: {
	commands: readonly T[];
	activeIndex: number;
	onSelect: (command: T) => void;
	className?: string;
	footer?: ReactNode;
}) {
	const t = useT();
	const menu = useRef<HTMLDivElement>(null);
	useEffect(() => {
		menu.current
			?.querySelectorAll<HTMLElement>('[data-testid="slash-command"]')
			[activeIndex]?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, commands.length]);
	return (
		<div
			ref={menu}
			data-testid="slash-menu"
			className={cn(
				"max-h-[40vh] w-[min(28rem,90%)] overflow-y-auto rounded-md border border-border-default bg-container-elevated-bg p-4 shadow-[var(--shadow-md)]",
				className,
			)}
		>
			{commands.map((command, index) => (
				<button
					key={`${command.source}:${command.sourceInfo.path}:${command.name}`}
					type="button"
					data-testid="slash-command"
					data-source={command.source}
					onClick={() => onSelect(command)}
					className={cn(
						"flex min-h-menu-row w-full items-center gap-8 rounded-sm px-8 text-left tr-text-ui focus-visible:focus-ring-inset",
						index === activeIndex ? "bg-control-bg-selected text-text-default" : "text-text-muted",
					)}
				>
					<span className="tr-code-text text-text-default">/{command.name}</span>
					{command.description ? (
						<span className="truncate tr-text-metadata">{command.description}</span>
					) : null}
					<span className="ml-auto shrink-0 text-text-muted tr-text-metadata">
						{command.source === "builtin"
							? t("prompt.slashMenu.builtinSource")
							: `${command.source}/${command.sourceInfo.scope}`}
					</span>
				</button>
			))}
			{footer}
		</div>
	);
}
