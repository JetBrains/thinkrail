import { RiArrowLeftSLine, RiCircleFill, RiCircleLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { type ReactNode, type TouchEvent, useRef } from "react";
import { useAppStore } from "../../store";
import { CONNECTION_STATUS_DOT, CONNECTION_STATUS_LABEL } from "../connectionStatus";
import { isEdgeSwipeBack, type MobileScreen, type TouchPoint } from "./screens";

function touchPoint(event: TouchEvent, list: "touches" | "changedTouches"): TouchPoint | null {
	const touch = event[list][0];
	return touch ? { x: touch.clientX, y: touch.clientY } : null;
}

function MobileConnectionStatus({ whileConnected }: { whileConnected: boolean }) {
	const t = useT();
	const status = useAppStore((s) => s.status);
	if (status === "connected" && !whileConnected) return null;
	const Dot = status === "connected" ? RiCircleFill : RiCircleLine;
	return (
		<span
			data-testid="connection-status"
			data-status={status}
			role="status"
			aria-label={t(CONNECTION_STATUS_LABEL[status])}
			className="inline-flex shrink-0 items-center gap-8 px-8 tr-text-metadata text-text-muted"
		>
			<Dot
				aria-hidden="true"
				className={`size-8 shrink-0 fill-current ${CONNECTION_STATUS_DOT[status]}`}
			/>
			<span aria-hidden="true">{t(CONNECTION_STATUS_LABEL[status])}</span>
		</span>
	);
}

/** One full-height phone screen: a header with back, title, connection status and an action, an optional strip under it, and the body. */
export function MobileScreenFrame({
	screen,
	title,
	subtitle,
	onBack,
	action,
	below,
	children,
}: {
	screen: MobileScreen["kind"];
	title: string;
	subtitle?: string | undefined;
	onBack?: (() => void) | undefined;
	action?: ReactNode;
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
				<MobileConnectionStatus whileConnected={onBack === undefined} />
				{action}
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
