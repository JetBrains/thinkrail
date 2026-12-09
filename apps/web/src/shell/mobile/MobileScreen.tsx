import { RiArrowLeftSLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { type ReactNode, type TouchEvent, useRef } from "react";
import { isEdgeSwipeBack, type MobileScreen, type TouchPoint } from "./screens";

function touchPoint(event: TouchEvent, list: "touches" | "changedTouches"): TouchPoint | null {
	const touch = event[list][0];
	return touch ? { x: touch.clientX, y: touch.clientY } : null;
}

/** One full-height phone screen: a header with back and title, an optional strip under it, and the body. */
export function MobileScreenFrame({
	screen,
	title,
	subtitle,
	onBack,
	trailing,
	below,
	children,
}: {
	screen: MobileScreen["kind"];
	title: string;
	subtitle?: string | undefined;
	onBack?: (() => void) | undefined;
	trailing?: ReactNode;
	below?: ReactNode;
	children: ReactNode;
}) {
	const t = useT();
	const swipeStart = useRef<TouchPoint | null>(null);
	return (
		<section
			data-testid="mobile-screen"
			data-screen={screen}
			className="flex min-h-0 flex-1 flex-col"
			onTouchStart={(event) => {
				swipeStart.current = onBack ? touchPoint(event, "touches") : null;
			}}
			onTouchCancel={() => {
				swipeStart.current = null;
			}}
			onTouchEnd={(event) => {
				const start = swipeStart.current;
				swipeStart.current = null;
				const end = touchPoint(event, "changedTouches");
				if (onBack && start && end && isEdgeSwipeBack(start, end)) onBack();
			}}
		>
			<header className="flex min-h-topbar-row shrink-0 items-center gap-8 border-b border-border-default bg-container-header-bg px-8 py-4">
				{onBack ? (
					<IconButton
						size="l"
						icon={RiArrowLeftSLine}
						label={t("shell.mobile.back")}
						data-testid="mobile-back"
						onClick={onBack}
					/>
				) : null}
				<div
					className={onBack ? "flex min-w-0 flex-1 flex-col" : "flex min-w-0 flex-1 flex-col px-8"}
				>
					<h1 data-testid="mobile-title" className="truncate tr-title-dialog text-text-default">
						{title}
					</h1>
					{subtitle ? (
						<p data-testid="mobile-subtitle" className="truncate tr-text-metadata text-text-subtle">
							{subtitle}
						</p>
					) : null}
				</div>
				{trailing}
			</header>
			{below}
			<div className="relative min-h-0 flex-1">
				<div className="absolute inset-0 flex flex-col">{children}</div>
			</div>
		</section>
	);
}

export function MobileEmpty({ text, children }: { text: string; children?: ReactNode }) {
	return (
		<div className="flex h-full flex-col items-center justify-center gap-12 p-16 text-center">
			<p className="tr-text-ui text-text-muted">{text}</p>
			{children}
		</div>
	);
}
