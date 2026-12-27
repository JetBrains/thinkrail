#!/usr/bin/env bun
import { exitOnErrors } from "./generatedFiles";
import { allStyles, loadTypography, validate } from "./typography";

const typography = loadTypography();
exitOnErrors("typography", validate(typography));

const styles = allStyles(typography);
console.log(
	`typography: valid — v${typography.metadata.version}, ` +
		`${Object.keys(typography.fontFamilies).length} families, ${Object.keys(typography.fontSizes).length} sizes, ` +
		`${Object.keys(typography.lineHeights).length} line-heights, ${styles.length} semantic styles ` +
		`(${styles.filter((s) => s.prose).length} prose across ` +
		`${Object.keys(typography.proseSystems).length} systems)`,
);
