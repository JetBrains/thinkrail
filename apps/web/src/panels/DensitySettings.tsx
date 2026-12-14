import { useT } from "@thinkrail/locales/react";
import { useRef, useState } from "react";
import {
	SettingsGroup,
	type SettingsReset,
	SettingsRow,
	SettingsSlider,
	SettingsSliderScale,
	sliderOffsetLabel,
} from "@/settingsKit";
import { DENSITY_STOPS, type Density, isDensity, useAppStore } from "@/store";
import { useClientPreferenceReset } from "./settingDefaults";
import { SETTING, settingProps } from "./settingsCatalog";

export interface DensityControlProps {
	density: Density;
	reset: SettingsReset;
	onChange: (density: Density) => void;
}

export function DensityControl({ density, reset, onChange }: DensityControlProps) {
	const t = useT();
	const props = settingProps(t, SETTING.density);
	const [draft, setDraft] = useState<Density | null>(null);
	const pending = useRef<Density | null>(null);
	const value = draft ?? density;
	const defaultLabel = t("common.default");
	const shown = sliderOffsetLabel(value, defaultLabel);
	return (
		<SettingsGroup title={t("settings.appearance.density.group")} scope="device">
			<SettingsRow
				{...props}
				testId="density"
				control={
					<SettingsSliderScale
						lowLabel={t("settings.appearance.density.denser")}
						highLabel={t("settings.appearance.density.roomier")}
						valueText={shown}
						reservedTexts={DENSITY_STOPS.map((stop) => sliderOffsetLabel(stop, defaultLabel))}
						valueTestId="density-value"
					>
						<SettingsSlider
							label={props.label}
							valueText={shown}
							value={value}
							min={Math.min(...DENSITY_STOPS)}
							max={Math.max(...DENSITY_STOPS)}
							marker={0}
							testId="density-input"
							onChange={(next) => {
								if (!isDensity(next)) return;
								pending.current = next;
								setDraft(next);
							}}
							onCommit={() => {
								const next = pending.current;
								pending.current = null;
								setDraft(null);
								if (next !== null && next !== density) onChange(next);
							}}
						/>
					</SettingsSliderScale>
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
