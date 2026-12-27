import type { Plugin, Rolldown } from "vite";

const HASHED_ASSETS_FILE = "hashed-assets.json";
const DEFAULT_HASH_LENGTH = 8;

type OutputNames = Pick<Rolldown.NormalizedOutputOptions, "assetFileNames">;
type OutputFile =
	| Pick<Rolldown.OutputChunk, "type" | "fileName" | "preliminaryFileName">
	| Pick<Rolldown.OutputAsset, "type" | "fileName">;

function hashedNamePattern(template: string): RegExp | null {
	if (!template.includes("[hash")) return null;
	const pattern = template
		.split(/(\[[^\]]+\])/)
		.map((part) => {
			const hash = /^\[hash(?::(\d+))?\]$/.exec(part);
			if (hash) return `[\\w-]{${hash[1] ?? DEFAULT_HASH_LENGTH}}`;
			return part.startsWith("[") ? ".*" : part.replace(/[.*+?^${}()|\\]/g, "\\$&");
		})
		.join("");
	return new RegExp(`^${pattern}$`);
}

export function hashedFileNames(
	{ assetFileNames }: OutputNames,
	files: readonly OutputFile[],
): string[] {
	const hashedAsset = typeof assetFileNames === "string" ? hashedNamePattern(assetFileNames) : null;
	return files
		.filter((file) =>
			file.type === "chunk"
				? file.preliminaryFileName !== file.fileName
				: hashedAsset?.test(file.fileName),
		)
		.map((file) => file.fileName)
		.sort();
}

export function hashedAssets(): Plugin {
	return {
		name: "thinkrail:hashed-assets",
		apply: "build",
		enforce: "post",
		generateBundle: {
			order: "post",
			handler(options, bundle) {
				this.emitFile({
					type: "asset",
					fileName: HASHED_ASSETS_FILE,
					source: JSON.stringify(hashedFileNames(options, Object.values(bundle))),
				});
			},
		},
	};
}
