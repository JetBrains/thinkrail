import type { PiPackagesCatalog } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import type { ReactNode } from "react";
import {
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
	return (
		<SettingsPage
			testId="extensions-advanced"
			title={t("settings.extensions.advanced.title")}
			description={t("settings.extensions.advanced.description")}
			back={back}
		>
			<SettingsGroup title={t("settings.extensions.advanced.group")}>
				{catalog === "loading" ? <LoadingRegion rows={2} className="py-8" /> : null}
				{catalog === "failed" ? failed : null}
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
