#!/usr/bin/env bun
import { exitOnErrors, writeOrCheck } from "./generatedFiles";
import {
	GENERATED_FONTS_PATH,
	GENERATED_PATH,
	loadTypography,
	renderCss,
	renderFontsCss,
	validate,
} from "./typography";

const typography = loadTypography();

exitOnErrors("typography", validate(typography));

writeOrCheck({
	label: "typography",
	version: typography.metadata.version,
	check: process.argv.includes("--check"),
	outputs: [
		{ path: GENERATED_PATH, content: renderCss(typography) },
		{ path: GENERATED_FONTS_PATH, content: renderFontsCss(typography) },
	],
});
