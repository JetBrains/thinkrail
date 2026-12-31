#!/usr/bin/env bun
import { writeOrCheck } from "./generatedFiles";
import { runningIconFiles } from "./runningIcon";

writeOrCheck({
	label: "running-icon",
	version: "1",
	check: process.argv.includes("--check"),
	outputs: runningIconFiles(),
});
