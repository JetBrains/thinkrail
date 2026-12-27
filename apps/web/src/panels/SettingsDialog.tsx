import { RiCloseLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@thinkrail/ui/dialog";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { preloadedLazy } from "@/components/preloadedLazy";
import { holdSettingsEscape } from "@/settingsKit";
import { type SettingsSection, useAppStore } from "@/store";
import { loadInAppSurvey } from "@/transport";
import type { SettingsSearchEntry } from "./settingsSearch";
import { focusSelectedSettingsTab } from "./settingsTabFocus";

const SettingsFrame = preloadedLazy(() => import("./SettingsFrame"));

export const preloadSettings = SettingsFrame.preload;

export interface SettingsDialogProps {
	readonly layoutSettings: ReactNode;
	readonly keyboardSettings: ReactNode;
	readonly updateSettings?: ReactNode;
	readonly searchEntries?: readonly SettingsSearchEntry[];
}

function SettingsLoading() {
	const t = useT();
	return (
		<>
			<DialogTitle className="sr-only">{t("settings.dialog.title")}</DialogTitle>
			<LoadingRegion className="flex-1 p-24" testId="settings-loading" />
		</>
	);
}

export function SettingsDialog(props: SettingsDialogProps) {
	const t = useT();
	const open = useAppStore((s) => s.settingsOpen);
	const lastFocused = useRef(new Map<SettingsSection, string>());
	const [dialogEl, setDialogEl] = useState<HTMLElement | null>(null);

	useEffect(() => {
		if (open) void loadInAppSurvey();
	}, [open]);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) useAppStore.getState().closeSettings();
			}}
		>
			<DialogContent
				ref={setDialogEl}
				data-testid="settings-dialog"
				data-settings-dialog=""
				hideClose
				aria-describedby={undefined}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					const root = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
					if (!focusSelectedSettingsTab(root)) root?.focus();
				}}
				onEscapeKeyDown={holdSettingsEscape}
				size="settings"
				className="gap-0 overflow-hidden p-0 md:flex-row"
			>
				<ErrorBoundary label={t("settings.dialog.title")} reportId="settings">
					<Suspense fallback={<SettingsLoading />}>
						<SettingsFrame {...props} container={dialogEl} lastFocused={lastFocused} />
					</Suspense>
				</ErrorBoundary>
				<DialogClose asChild>
					<IconButton
						icon={RiCloseLine}
						label={t("common.close")}
						tabIndex={0}
						className="absolute top-12 right-12"
					/>
				</DialogClose>
			</DialogContent>
		</Dialog>
	);
}
