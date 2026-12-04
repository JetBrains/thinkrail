import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { FullConfig, Reporter, TestCase } from "@playwright/test/reporter";

export const FLAKY_MARKER = "FLAKY.txt";

export default class FlakyMarkerReporter implements Reporter {
	private readonly flaky = new Set<string>();
	private folder: string;
	private readonly relativeToConfig: boolean;

	constructor(options: { outputFolder?: string } = {}) {
		this.folder = options.outputFolder ?? "playwright-report";
		this.relativeToConfig = options.outputFolder !== undefined;
	}

	onBegin(config: FullConfig): void {
		if (this.relativeToConfig && config.configFile) {
			this.folder = resolve(dirname(config.configFile), this.folder);
		}
	}

	onTestEnd(test: TestCase): void {
		if (test.outcome() === "flaky") this.flaky.add(test.titlePath().filter(Boolean).join(" › "));
	}

	onEnd(): void {
		if (this.flaky.size === 0) return;
		mkdirSync(this.folder, { recursive: true });
		writeFileSync(join(this.folder, FLAKY_MARKER), `${[...this.flaky].sort().join("\n")}\n`);
	}

	printsToStdio(): boolean {
		return false;
	}
}
