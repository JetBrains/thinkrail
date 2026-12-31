import { useT } from "@thinkrail/locales/react";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { type ReactNode, Suspense, useEffect } from "react";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { preloadedLazy } from "../components/preloadedLazy";
import { whenIdle, whenPageActive } from "../lib";
import { preloadSettings, SettingsDialog } from "../panels/SettingsDialog";
import { SETTING_ATTR, SettingsLine } from "../settingsKit";
import { useAppStore } from "../store";
import { UpdateSettings, type useUpdates } from "../updates";
import { useShortcutSearchEntries } from "./useShortcutSearchEntries";

const IDLE_TIMEOUT_MS = 2000;
const FALLBACK_DELAY_MS = 1500;

const LayoutSettings = preloadedLazy<object>(() =>
	import("./LayoutSettings").then((module) => ({ default: module.LayoutSettings })),
);

const KeyboardSettings = preloadedLazy<object>(() =>
	import("./KeyboardSettings").then((module) => ({ default: module.KeyboardSettings })),
);

function preloadAll(): void {
	for (const preload of [preloadSettings, LayoutSettings.preload, KeyboardSettings.preload]) {
		preload().catch(() => {});
	}
}

function LazySection({ children }: { readonly children: ReactNode }) {
	const t = useT();
	return (
		<ErrorBoundary
			label={t("settings.dialog.title")}
			reportId="settings-section"
			wrapFallback={(fallback) => <SettingsLine rowId="section-error">{fallback}</SettingsLine>}
		>
			<Suspense
				fallback={
					<div {...{ [SETTING_ATTR.sectionLoading]: "" }}>
						<LoadingRegion testId="settings-section-loading" />
					</div>
				}
			>
				{children}
			</Suspense>
		</ErrorBoundary>
	);
}

export function SettingsHost({
	nativeShortcuts,
	updates,
}: {
	readonly nativeShortcuts: boolean;
	readonly updates: ReturnType<typeof useUpdates>;
}) {
	const open = useAppStore((state) => state.settingsOpen);
	const searchEntries = useShortcutSearchEntries(nativeShortcuts);

	useEffect(() => {
		if (open) {
			preloadAll();
			return;
		}
		return whenPageActive(
			(run) => whenIdle(run, { timeout: IDLE_TIMEOUT_MS, fallbackDelay: FALLBACK_DELAY_MS }),
			preloadAll,
		);
	}, [open]);

	return (
		<SettingsDialog
			layoutSettings={
				<LazySection key="layout">
					<LayoutSettings />
				</LazySection>
			}
			keyboardSettings={
				<LazySection key="keyboard">
					<KeyboardSettings />
				</LazySection>
			}
			searchEntries={searchEntries}
			updateSettings={updates ? <UpdateSettings updates={updates} /> : undefined}
		/>
	);
}
