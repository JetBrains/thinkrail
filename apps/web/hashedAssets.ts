import type { Plugin, Rolldown } from "vite";

const HASHED_ASSETS_FILE = "hashed-assets.json";

function hashedNames(
	name: string,
	found: (fileNames: readonly string[], context: Rolldown.PluginContext) => void,
): Plugin {
	const templated = new Set<string>();
	return {
		name,
		enforce: "post",
		outputOptions(options) {
			const { assetFileNames } = options;
			if (assetFileNames === undefined) return null;
			return {
				...options,
				assetFileNames(asset) {
					const template =
						typeof assetFileNames === "function" ? assetFileNames(asset) : assetFileNames;
					if (template.includes("[hash")) for (const known of asset.names) templated.add(known);
					return template;
				},
			};
		},
		generateBundle: {
			order: "post",
			handler(_options, bundle) {
				const hashed = Object.values(bundle).filter((file) =>
					file.type === "chunk"
						? file.preliminaryFileName !== file.fileName
						: file.names.some((known) => templated.has(known)),
				);
				found(
					hashed.map((file) => file.fileName),
					this,
				);
			},
		},
	};
}

export function hashedAssets(): { app: Plugin; worker: () => Plugin } {
	const fromWorkers = new Set<string>();
	return {
		app: {
			...hashedNames("thinkrail:hashed-assets", (fileNames, context) => {
				context.emitFile({
					type: "asset",
					fileName: HASHED_ASSETS_FILE,
					source: JSON.stringify([...new Set([...fileNames, ...fromWorkers])].sort()),
				});
			}),
			apply: "build",
		},
		worker: () =>
			hashedNames("thinkrail:hashed-worker-assets", (fileNames) => {
				for (const fileName of fileNames) fromWorkers.add(fileName);
			}),
	};
}
