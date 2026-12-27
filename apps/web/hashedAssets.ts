import type { Plugin, Rolldown } from "vite";

const HASHED_ASSETS_FILE = "hashed-assets.json";

function hashedNames(
	name: string,
	found: (fileNames: readonly string[], context: Rolldown.PluginContext) => void,
): Plugin {
	const hashedByTemplate = new Map<string, boolean>();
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
					const hashed = template.includes("[hash");
					for (const known of asset.names) {
						hashedByTemplate.set(known, hashed && hashedByTemplate.get(known) !== false);
					}
					return template;
				},
			};
		},
		generateBundle: {
			order: "post",
			handler(_options, bundle) {
				const files = Object.values(bundle);
				const owners = new Map<string, number>();
				for (const file of files) {
					if (file.type === "chunk") continue;
					for (const known of file.names) owners.set(known, (owners.get(known) ?? 0) + 1);
				}
				const hashed = files.filter((file) =>
					file.type === "chunk"
						? file.preliminaryFileName !== file.fileName
						: file.names.length > 0 &&
							file.names.every((known) => hashedByTemplate.get(known) && owners.get(known) === 1),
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
