import { type RemixiconComponentType, RiArrowDownSLine, RiArrowRightSLine } from "@remixicon/react";
import {
	type McpServerResourceSummary,
	type ResourceTally,
	resourceTallyTotal,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import type { ReactNode } from "react";
import { mcpNeedsAction } from "@/lib";
import { ListStateIcon } from "./resourceRow";

export type RosterSection = "subagent" | "command" | "mcp";

export interface SectionChoice {
	open: boolean;
	defaultOpen: boolean;
}

export type SectionChoices = Partial<Record<RosterSection, SectionChoice>>;

export type SectionDefaults = Record<RosterSection, boolean>;

export function rosterSectionDefaults({
	subagents,
	commands,
	mcpServers,
}: {
	subagents: readonly unknown[];
	commands: readonly unknown[];
	mcpServers?: readonly McpServerResourceSummary[] | null | undefined;
}): SectionDefaults {
	return {
		subagent: subagents.length > 0,
		command: commands.length > 0,
		mcp: (mcpServers ?? []).some((server) => mcpNeedsAction(server.state)),
	};
}

export function sectionOpen(choice: SectionChoice | undefined, defaultOpen: boolean): boolean {
	return choice && choice.defaultOpen === defaultOpen ? choice.open : defaultOpen;
}

/** Drops every choice whose default has since changed, so it can never come back with that default; the same object when none did. */
export function pruneSectionChoices(
	choices: SectionChoices,
	defaults: SectionDefaults,
): SectionChoices {
	const sections = Object.keys(choices) as RosterSection[];
	const stale = sections.filter((section) => choices[section]?.defaultOpen !== defaults[section]);
	if (stale.length === 0) return choices;
	return Object.fromEntries(
		sections
			.filter((section) => !stale.includes(section))
			.map((section) => [section, choices[section]]),
	);
}

export function OutcomeTally({ tally }: { tally: ResourceTally }) {
	const stopped = tally.stopped + tally.interrupted;
	return (
		<span aria-hidden className="ml-auto flex shrink-0 items-center gap-8 tabular-nums">
			{tally.done > 0 ? (
				<span className="inline-flex items-center gap-2">
					<ListStateIcon state="done" />
					{tally.done}
				</span>
			) : null}
			{tally.failed > 0 ? (
				<span className="inline-flex items-center gap-2">
					<ListStateIcon state="failed" />
					{tally.failed}
				</span>
			) : null}
			{stopped > 0 ? (
				<span className="inline-flex items-center gap-2">
					<ListStateIcon state="stopped" />
					{stopped}
				</span>
			) : null}
		</span>
	);
}

export function SectionHeader({
	section,
	icon: Icon,
	title,
	meta,
	active,
	tally,
	open,
	onToggle,
	action,
}: {
	section: RosterSection;
	icon: RemixiconComponentType;
	title: string;
	meta: string;
	active?: string | null | undefined;
	tally?: ResourceTally | null | undefined;
	open: boolean;
	onToggle: () => void;
	action?: ReactNode;
}) {
	const t = useT();
	const Chevron = open ? RiArrowDownSLine : RiArrowRightSLine;
	const outcomes = tally
		? t("resources.inspector.foldAllLabel", {
				count: resourceTallyTotal(tally),
				done: tally.done,
				failed: tally.failed,
				stopped: tally.stopped + tally.interrupted,
			})
		: null;
	return (
		<div className="col-span-full flex h-panel-row min-w-0 items-center gap-4">
			<h3 className="flex min-w-0 flex-1">
				<button
					type="button"
					tabIndex={0}
					data-testid="resources-section-toggle"
					data-section={section}
					data-focus-fallback={`resources:${section}`}
					aria-expanded={open}
					aria-label={
						outcomes
							? t("resources.inspector.sectionLabel", {
									title: active ? `${title} · ${active}` : title,
									outcomes,
								})
							: undefined
					}
					onClick={onToggle}
					className="flex h-panel-row min-w-0 flex-1 items-center gap-4 rounded-sm px-8 text-left text-text-muted hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
				>
					<Chevron aria-hidden className="size-14 shrink-0 text-text-subtle" />
					<Icon aria-hidden className="size-14 shrink-0" />
					<span className="shrink-0 tr-text-emphasis">{title}</span>{" "}
					{meta ? (
						<span className="min-w-0 truncate text-text-subtle tr-text-metadata">· {meta}</span>
					) : null}
					{tally ? (
						<span className="ml-auto flex shrink-0 text-text-subtle tr-text-metadata">
							<OutcomeTally tally={tally} />
						</span>
					) : null}
				</button>
			</h3>
			{action}
		</div>
	);
}
