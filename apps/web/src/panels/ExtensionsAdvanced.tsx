import type { PiPackagesCatalog } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
	revealSetting,
	type SettingsBack,
	SettingsGroup,
	SettingsLine,
	SettingsList,
	SettingsPage,
} from "@/settingsKit";
import { LooseRow, type PiPackageAction } from "./PiPackagesSettings";
import { SETTING } from "./settingsCatalog";

export interface ExtensionsAdvancedProps {
	catalog: PiPackagesCatalog | "loading" | "failed";
	back: SettingsBack;
	busy: ReadonlySet<string>;
	errors: ReadonlyMap<string, string>;
	onAction: (action: PiPackageAction) => void;
	failed: ReactNode;
}

const LOADING_ROW = "extension-files-loading";

/** A focusable `extension-files` landing while `packages.list` is read, so a search jump lands however slow the read is. */
function FilesLoadingRow({ onLeaveFocused }: { onLeaveFocused: () => void }) {
	const t = useT();
	useLayoutEffect(
		() => () => {
			if (document.activeElement?.closest(`[data-setting-row="${LOADING_ROW}"]`)) onLeaveFocused();
		},
		[onLeaveFocused],
	);
	return (
		<SettingsLine
			rowId={LOADING_ROW}
			settingId={SETTING.extensionFiles.id}
			testId="extension-files-loading"
			className="flex flex-col gap-4 py-8"
		>
			<p className="tr-text-metadata text-text-muted">{t("common.loading")}</p>
			<LoadingRegion rows={2} />
		</SettingsLine>
	);
}

export function ExtensionsAdvanced({
	catalog,
	back,
	busy,
	errors,
	onAction,
	failed,
}: ExtensionsAdvancedProps) {
	const t = useT();
	const loose = catalog === "loading" || catalog === "failed" ? [] : catalog.loose;
	const carryFocus = useRef(false);
	const onLeaveFocused = useCallback(() => {
		carryFocus.current = true;
	}, []);
	useEffect(() => {
		if (catalog === "loading" || !carryFocus.current) return;
		carryFocus.current = false;
		const content = document.querySelector<HTMLElement>("[data-settings-content]");
		if (content) revealSetting(content, SETTING.extensionFiles.id);
	}, [catalog]);
	return (
		<SettingsPage
			testId="extensions-advanced"
			title={t("settings.extensions.advanced.title")}
			description={t("settings.extensions.advanced.description")}
			back={back}
		>
			<SettingsGroup title={t("settings.extensions.advanced.group")}>
				{catalog === "loading" ? <FilesLoadingRow onLeaveFocused={onLeaveFocused} /> : null}
				{catalog === "failed" ? (
					<div data-setting-id={SETTING.extensionFiles.id}>{failed}</div>
				) : null}
				{catalog !== "loading" && catalog !== "failed" && loose.length === 0 ? (
					<SettingsLine
						rowId="extension-files-empty"
						settingId={SETTING.extensionFiles.id}
						testId="extension-files-empty"
						className="py-8 tr-text-metadata text-text-muted"
					>
						{t("settings.extensions.advanced.empty")}
					</SettingsLine>
				) : null}
				{loose.length > 0 ? (
					<SettingsList
						focusList="extension-files"
						label={t("settings.extensions.advanced.group")}
						rowIds={loose.map((entry) => `file:${entry.path}`)}
						settingId={SETTING.extensionFiles.id}
						testId="extension-files-list"
					>
						{loose.map((entry) => (
							<LooseRow
								key={entry.path}
								entry={entry}
								busy={busy.has(entry.path)}
								error={errors.get(entry.path)}
								onAction={onAction}
							/>
						))}
					</SettingsList>
				) : null}
			</SettingsGroup>
		</SettingsPage>
	);
}
