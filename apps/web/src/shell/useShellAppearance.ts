import { useEffect, useState } from "react";
import {
	applyFontPreference,
	DEFAULT_FONT_PREFERENCE,
	installUserFonts,
	writeFontsHint,
} from "../fonts";
import { useAppStore } from "../store";
import {
	applyThemePreference,
	clearUserThemes,
	installUserThemes,
	onSystemAppearanceChange,
	readThemeHint,
	writeThemeHint,
} from "../themes";
import { hostUrl, supportsFonts, supportsUserThemes } from "../transport";

/** Applies the hydrated theme and font settings; both shell projections mount it once. */
export function useShellAppearance(): void {
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const [themeHint] = useState(readThemeHint);
	const welcomeGeneration = useAppStore((s) => s.welcomeGeneration);
	const theme = useAppStore((s) => s.theme);
	const themeMode = useAppStore((s) => s.themeMode);
	const systemThemePair = useAppStore((s) => s.systemThemePair);
	const userThemes = useAppStore((s) => s.userThemes);
	const userThemesUnsupported = welcomeGeneration > 0 && !supportsUserThemes(protocolVersion);
	useEffect(() => {
		if (userThemes) installUserThemes(userThemes.files);
		else if (userThemesUnsupported) clearUserThemes();
		const preference =
			welcomeGeneration === 0
				? themeHint
				: { theme, themeMode, ...(systemThemePair ? { systemThemePair } : {}) };
		const apply = () => applyThemePreference(preference);
		apply();
		if (welcomeGeneration > 0) writeThemeHint(preference);
		return preference.themeMode === "system" ? onSystemAppearanceChange(apply) : undefined;
	}, [
		themeHint,
		welcomeGeneration,
		theme,
		themeMode,
		systemThemePair,
		userThemes,
		userThemesUnsupported,
	]);
	const interfaceFont = useAppStore((s) => s.interfaceFont);
	const codeFont = useAppStore((s) => s.codeFont);
	const codeFontSize = useAppStore((s) => s.codeFontSize);
	const terminalFontSize = useAppStore((s) => s.terminalFontSize);
	const codeLigatures = useAppStore((s) => s.codeLigatures);
	const fontWeightOffset = useAppStore((s) => s.fontWeightOffset);
	const userFonts = useAppStore((s) => s.userFonts);
	const fontsSupported = supportsFonts(protocolVersion);
	useEffect(() => {
		if (welcomeGeneration === 0) return;
		if (!fontsSupported) {
			installUserFonts([]);
			applyFontPreference(DEFAULT_FONT_PREFERENCE);
			writeFontsHint(DEFAULT_FONT_PREFERENCE, []);
			return;
		}
		const preference = {
			interfaceFont,
			codeFont,
			codeFontSize,
			terminalFontSize,
			codeLigatures,
			fontWeightOffset,
		};
		if (userFonts) installUserFonts(userFonts.files, hostUrl);
		applyFontPreference(preference);
		if (userFonts) writeFontsHint(preference, userFonts.files);
	}, [
		welcomeGeneration,
		fontsSupported,
		interfaceFont,
		codeFont,
		codeFontSize,
		terminalFontSize,
		codeLigatures,
		fontWeightOffset,
		userFonts,
	]);
}
