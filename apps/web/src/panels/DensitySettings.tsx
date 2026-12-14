import { useT } from "@thinkrail/locales/react";
import { useRef, useState } from "react";
import {
	revealNextFrame,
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
	const input = useRef<HTMLInputElement>(null);
	const discard = () => {
		pending.current = null;
		setDraft(null);
	};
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
							inputRef={input}
							onChange={(next) => {
								if (!isDensity(next)) return;
								pending.current = next;
								setDraft(next);
							}}
							onCommit={() => {
								const next = pending.current;
								discard();
								if (next === null || next === density) return;
								onChange(next);
								revealNextFrame(input.current);
							}}
							onCancel={discard}
						/>
					</SettingsSliderScale>
				}
				reset={{
					...reset,
					reserve: true,
					onReset: () => {
						discard();
						reset.onReset();
					},
				}}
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
