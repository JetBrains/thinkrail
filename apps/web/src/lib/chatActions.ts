import type { ComponentType } from "react";

export interface ChatActionTarget {
	readonly workspaceId: string;
	readonly sessionId: string;
}

export type ActionBadgeTone = "error" | "warning" | "info";

export interface ActionBadge {
	readonly count: number;
	readonly tone: ActionBadgeTone;
	/** What the count is ("3 findings to look at"), said after the action's name. */
	readonly label: string;
}

export interface ChatAction {
	readonly id: string;
	readonly label: string;
	readonly menuLabel: string;
	readonly icon: ComponentType<{ className?: string | undefined }>;
	readonly run: (target: ChatActionTarget) => void;
	readonly badge?: ActionBadge | undefined;
}
