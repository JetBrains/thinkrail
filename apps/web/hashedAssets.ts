import type { Plugin, Rolldown } from "vite";

const HASHED_ASSETS_FILE = "hashed-assets.json";

type OutputNames = Pick<Rolldown.NormalizedOutputOptions, "assetFileNames">;
type OutputFile =
	| Pick<Rolldown.OutputChunk, "type" | "fileName" | "preliminaryFileName">
	| Pick<Rolldown.OutputAsset, "type" | "fileName" | "names">;

export function hashedFileNames(
	{ assetFileNames }: OutputNames,
	files: readonly OutputFile[],
): string[] {
	const templateHashes = typeof assetFileNames === "string" && assetFileNames.includes("[hash");
	return files
		.filter((file) =>
			file.type === "chunk"
				? file.preliminaryFileName !== file.fileName
				: templateHashes && file.names.length > 0,
		)
		.map((file) => file.fileName);
}

export function hashedAssets(): { app: Plugin; worker: () => Plugin } {
	const fromWorkers = new Set<string>();
	return {
		app: {
			name: "thinkrail:hashed-assets",
			apply: "build",
			enforce: "post",
			generateBundle: {
				order: "post",
				handler(options, bundle) {
					const named = new Set(hashedFileNames(options, Object.values(bundle)));
					const listed = Object.keys(bundle).filter(
						(name) => named.has(name) || fromWorkers.has(name),
					);
					this.emitFile({
						type: "asset",
						fileName: HASHED_ASSETS_FILE,
						source: JSON.stringify(listed.sort()),
					});
				},
			},
		},
		worker: () => ({
			name: "thinkrail:hashed-worker-assets",
			enforce: "post",
			generateBundle: {
				order: "post",
				handler(options, bundle) {
					for (const name of hashedFileNames(options, Object.values(bundle))) fromWorkers.add(name);
				},
			},
		}),
	};
}
