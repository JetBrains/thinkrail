#!/usr/bin/env bun
import { type Colors, GENERATED_CSS_PATH, loadColors, renderCss, validate } from "./colors";
import { exitOnErrors, writeOrCheck } from "./generatedFiles";

const colors: Colors = loadColors();

exitOnErrors("colors", validate(colors));

writeOrCheck({
	label: "colors",
	version: colors.metadata.version,
	check: process.argv.includes("--check"),
	outputs: [{ path: GENERATED_CSS_PATH, content: renderCss(colors) }],
});
