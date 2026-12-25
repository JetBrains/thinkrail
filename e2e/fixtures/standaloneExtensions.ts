import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_DATA_DIR } from "./paths";
import type { E2eWire } from "./wire";

/** The folder of staged packages; set only by `bun run e2e:unbundled`. */
export const STANDALONE_EXTENSIONS_ENV = "THINKRAIL_E2E_STANDALONE_EXTENSIONS";

/** The built-in order, so contributions meet in the order the bundled app shows them. */
const NAMES = [
	"visualize",
	"ask-user-question",
	"hint-mode",
	"web-access",
	"next-steps",
	"outputs",
	"session-insights",
];
const LOAD_TIMEOUT_MS = 60_000;

/** The sources every test starts from: none, or the staged packages. */
export function baselineExtensionSources(): string[] {
	const dir = process.env[STANDALONE_EXTENSIONS_ENV];
	return dir ? NAMES.map((name) => join(dir, name)) : [];
}

export function declareStandaloneExtensions(): void {
	const extensions = baselineExtensionSources();
	if (extensions.length === 0) return;
	writeFileSync(join(E2E_DATA_DIR, "extensions.json"), JSON.stringify({ extensions }));
}

export async function waitForStandaloneExtensions(wire: E2eWire): Promise<void> {
	if (!process.env[STANDALONE_EXTENSIONS_ENV]) return;
	const deadline = Date.now() + LOAD_TIMEOUT_MS;
	for (;;) {
		const entries = await wire.request("extension.list", {}, LOAD_TIMEOUT_MS);
		const loaded = entries.filter(
			(entry) => entry.kind === "installed" && entry.state === "loaded",
		);
		if (loaded.length === NAMES.length && entries.length === NAMES.length) return;
		if (Date.now() > deadline)
			throw new Error(`the staged extensions did not load: ${JSON.stringify(entries)}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}
