import { useT } from "@thinkrail/locales/react";
import { SettingsGroup, type SettingsReset, SettingsRow, SettingsSlider } from "@/settingsKit";
import { DENSITY_STOPS, type Density, isDensity, useAppStore } from "@/store";
import { useClientPreferenceReset } from "./settingDefaults";
import { SETTING, settingProps } from "./settingsCatalog";

export function densityLabel(density: Density, defaultLabel: string): string {
	return density === 0 ? defaultLabel : density > 0 ? `+${density}` : `−${-density}`;
}

export interface DensityControlProps {
	density: Density;
	reset: SettingsReset;
	onChange: (density: Density) => void;
}

export function DensityControl({ density, reset, onChange }: DensityControlProps) {
	const t = useT();
	const props = settingProps(t, SETTING.density);
	const shown = densityLabel(density, t("common.default"));
	return (
		<SettingsGroup title={t("settings.appearance.density.group")} scope="device">
			<SettingsRow
				{...props}
				testId="density"
				control={
					<div className="flex items-center gap-8 text-text-muted tr-text-metadata">
						<span>{t("settings.appearance.density.denser")}</span>
						<div className="w-160">
							<SettingsSlider
								label={props.label}
								valueText={shown}
								value={density}
								min={Math.min(...DENSITY_STOPS)}
								max={Math.max(...DENSITY_STOPS)}
								marker={0}
								testId="density-input"
								onChange={(next) => {
									if (isDensity(next)) onChange(next);
								}}
								onCommit={() => {}}
							/>
						</div>
						<span>{t("settings.appearance.density.roomier")}</span>
						<span
							data-testid="density-value"
							className="w-64 text-right text-text-default tr-text-ui"
						>
							{shown}
						</span>
					</div>
				}
				reset={{ ...reset, reserve: true }}
			/>
		</SettingsGroup>
	);
}

export function DensityGroup() {
	const density = useAppStore((state) => state.density);
	const setDensity = useAppStore((state) => state.setDensity);
	const reset = useClientPreferenceReset("density");
	return <DensityControl density={density} reset={reset} onChange={setDensity} />;
}
