import {
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
} from "@remixicon/react";
import type { ReactNode } from "react";
import { AttentionDot } from "@/components/AttentionDot";
import { RunningIcon } from "@/components/RunningIcon";

export function SectionHeader({
	title,
	collapsed,
	count,
	needsAttention,
	isRunning,
	onToggle,
	testId,
	children,
}: {
	title: string;
	collapsed: boolean;
	count: number;
	needsAttention: boolean;
	isRunning: boolean;
	onToggle: () => void;
	testId: string;
	children?: ReactNode;
}) {
	const Chevron = collapsed ? ChevronRight : ChevronDown;
	const attention = collapsed && needsAttention;
	const running = collapsed && isRunning;
	return (
		<header className="flex h-panel-row items-center justify-between pr-4 pl-8">
			<button
				type="button"
				tabIndex={0}
				aria-expanded={!collapsed}
				data-testid={`${testId}-toggle`}
				data-expanded={!collapsed}
				data-attention={attention || undefined}
				data-running={running || undefined}
				onClick={onToggle}
				className="-mx-4 flex min-w-0 flex-1 items-center gap-4 rounded-sm px-4 text-left text-text-muted hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				<Chevron className="size-14 shrink-0" />
				<span className="tr-text-eyebrow">{title}</span>
				{collapsed && count > 0 ? (
					<span data-testid={`${testId}-count`} className="shrink-0 tr-text-metadata">
						{count}
					</span>
				) : null}
				{running ? <RunningIcon className="size-14 text-text-muted" /> : null}
				{attention ? <AttentionDot /> : null}
			</button>
			{children}
		</header>
	);
}
