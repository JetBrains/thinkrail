import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import type { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { configurePiRuntime } from "./piRuntime";

type FauxCore = ReturnType<typeof createFauxCore>;
export type FauxModel = ReturnType<typeof fauxModel>;

export function fauxModel(id: string, cost = 0) {
	return {
		id,
		name: id,
		reasoning: false,
		input: ["text"] as ("text" | "image")[],
		cost: { input: cost, output: cost, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 100_000,
		maxTokens: 4096,
	};
}

export async function emptyModelRuntime(): Promise<ModelRuntime> {
	return ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
}

export async function installFauxRuntime(
	provider: string,
	faux: FauxCore,
	model: FauxModel,
): Promise<ModelRuntime> {
	const runtime = await emptyModelRuntime();
	runtime.registerProvider(provider, {
		api: faux.api,
		apiKey: "test",
		baseUrl: "http://faux.local",
		streamSimple: faux.streamSimple,
		models: [{ ...model, api: faux.api }],
	});
	configurePiRuntime(runtime);
	return runtime;
}

export function overrideEnv(vars: Record<string, string>): () => void {
	const saved = Object.keys(vars).map((key) => [key, process.env[key]] as const);
	for (const [key, value] of Object.entries(vars)) process.env[key] = value;
	return () => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
}

export async function waitFor<T>(
	read: () => T | undefined | false | Promise<T | undefined | false>,
	ms = 15_000,
): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (value !== undefined && value !== false) return value;
		if (Date.now() > deadline) throw new Error("condition timed out");
		await Bun.sleep(10);
	}
}

export function tempDirs(prefix: string): { make: () => string; cleanup: () => void } {
	const made: string[] = [];
	return {
		make: () => {
			const path = mkdtempSync(join(tmpdir(), prefix));
			made.push(path);
			return path;
		},
		cleanup: () => {
			for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
		},
	};
}
