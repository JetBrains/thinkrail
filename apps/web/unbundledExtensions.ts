import type { Plugin } from "vite";

const EMPTY_ID = "\0unbundled-extensions";
const REGISTRY = /[\\/]src[\\/]extensions[\\/]registry\.ts$/;
const STYLES = /[\\/]src[\\/]index\.css$/;
const EXTENSION_SOURCE = /^@source "[^"]*thinkrail-extensions[^"]*";$/m;

/** The app without its built-in extensions: neither their code nor their classes (e2e/SPEC.md § Installed extensions). */
export function unbundledExtensions(): Plugin {
	return {
		name: "thinkrail:unbundled-extensions",
		enforce: "pre",
		resolveId(source, importer) {
			return source === "./bundled" && importer && REGISTRY.test(importer) ? EMPTY_ID : null;
		},
		load(id) {
			return id === EMPTY_ID ? "export const webExtensions = [];" : null;
		},
		transform(code, id) {
			if (!STYLES.test(id)) return null;
			if (!EXTENSION_SOURCE.test(code)) throw new Error("index.css no longer scans the extensions");
			return { code: code.replace(EXTENSION_SOURCE, ""), map: null };
		},
	};
}
