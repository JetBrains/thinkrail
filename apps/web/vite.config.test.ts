import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ConfigEnv, UserConfig } from "vite";
import config from "./vite.config";

const ENTITIES = "decode-named-character-reference";
const MICROMARK = "/repo/node_modules/.bun/micromark@4.0.2/node_modules/micromark/lib/compile.js";

function configFor(env: Pick<ConfigEnv, "command" | "mode">): UserConfig {
	return config({ ...env, isSsrBuild: false, isPreview: false });
}

function aliasOf(user: UserConfig, source: string): string | undefined {
	const alias = user.resolve?.alias;
	if (!Array.isArray(alias)) return undefined;
	const entry = alias.find((candidate) =>
		typeof candidate.find === "string" ? candidate.find === source : candidate.find.test(source),
	);
	return entry?.replacement;
}

async function workerResolution(user: UserConfig, source: string): Promise<unknown> {
	for (const plugin of (await user.worker?.plugins?.()) ?? []) {
		const resolveId = plugin && "resolveId" in plugin ? plugin.resolveId : undefined;
		if (typeof resolveId !== "function") continue;
		const id = await Reflect.apply(resolveId, {}, [source, MICROMARK, {}]);
		if (id) return id;
	}
	return null;
}

test("serving resolves the entity decoder to a DOM-free entry for the whole dev graph, workers included", async () => {
	const served = configFor({ command: "serve", mode: "development" });
	const entries = [served.optimizeDeps?.entries ?? []].flat();
	expect(entries).toContain("src/chat/composerPaste.worker.ts");
	for (const path of entries) expect(existsSync(join(import.meta.dir, path))).toBe(true);
	const entry = aliasOf(served, ENTITIES);
	if (!entry) throw new Error("no dev resolution for the entity decoder");
	expect(typeof document).toBe("undefined");
	const { decodeNamedCharacterReference } = await import(entry);
	expect(decodeNamedCharacterReference("amp")).toBe("&");
	expect(decodeNamedCharacterReference("notit")).toBe(false);
});

test("a production build keeps the page on the browser entry and gives workers the same DOM-free entry", async () => {
	const served = aliasOf(configFor({ command: "serve", mode: "development" }), ENTITIES);
	for (const mode of ["production", "profile"]) {
		const build = configFor({ command: "build", mode });
		expect(aliasOf(build, ENTITIES)).toBeUndefined();
		expect(await workerResolution(build, ENTITIES)).toBe(served);
		expect(await workerResolution(build, "character-entities")).toBeNull();
		expect(await workerResolution(build, `${ENTITIES}-x`)).toBeNull();
	}
});
