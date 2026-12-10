import { RiBookOpenLine, RiErrorWarningLine, RiStackLine } from "@remixicon/react";
import type { Translator } from "@thinkrail/locales/react";
import type { ChatHeaderItem } from "./ChatHeader";

export interface HeaderResources {
	activeCount: number | null;
	working: boolean;
	mcpAttention: number;
	onToggle: () => void;
	onOpenMcpSettings: () => void;
}

export interface HeaderSkills {
	stale: boolean;
	onOpen: () => void;
}

export function chatHeaderItems(
	t: Translator,
	{ resources, skills }: { resources: HeaderResources | null; skills: HeaderSkills | null },
): ChatHeaderItem[] {
	const items: ChatHeaderItem[] = [];
	if (resources) {
		const { activeCount } = resources;
		items.push({
			id: "resources",
			testId: "resources-trigger",
			label: t("resources.button.label"),
			ariaLabel:
				activeCount === null
					? t("resources.button.ariaUnavailable")
					: t("resources.button.ariaActive", { count: activeCount }),
			icon: RiStackLine,
			iconClassName: resources.working ? "motion-safe:animate-working" : undefined,
			detail: activeCount === null ? "—" : String(activeCount),
			data: {
				"data-active-count": activeCount === null ? "unknown" : String(activeCount),
				...(resources.working ? { "data-live": "true" } : {}),
			},
			onSelect: resources.onToggle,
		});
		if (resources.mcpAttention > 0) {
			items.push({
				id: "mcp-attention",
				testId: "resources-mcp-attention",
				label: t("resources.attention.label", { count: resources.mcpAttention }),
				icon: RiErrorWarningLine,
				iconClassName: "text-feedback-warning",
				attention: true,
				data: { "data-count": String(resources.mcpAttention) },
				onSelect: resources.onOpenMcpSettings,
			});
		}
	}
	if (skills) {
		items.push({
			id: "skills",
			testId: "open-skills",
			label: skills.stale ? t("chat.skills.buttonStale") : t("chat.skills.title"),
			icon: RiBookOpenLine,
			attention: skills.stale,
			...(skills.stale ? { data: { "data-stale": "true" } } : {}),
			onSelect: skills.onOpen,
		});
	}
	return items;
}
