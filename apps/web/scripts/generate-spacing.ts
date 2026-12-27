#!/usr/bin/env bun
import { exitOnErrors, writeOrCheck } from "./generatedFiles";
import { GENERATED_PATH, loadSpacing, renderCss, type Spacing, validate } from "./spacing";

const spacing: Spacing = loadSpacing();

exitOnErrors("spacing", validate(spacing));

writeOrCheck({
	label: "spacing",
	version: spacing.metadata.version,
	check: process.argv.includes("--check"),
	outputs: [{ path: GENERATED_PATH, content: renderCss(spacing) }],
});
