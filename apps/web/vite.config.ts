import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { diffsStub } from "./diffsStub";
import { posthogSourceMapUpload, sourceMapRelease } from "./sourceMapUpload";

function envPort(name: string): number | undefined {
	const raw = process.env[name];
	if (raw === undefined) return undefined;
	const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
	if (port >= 0 && port <= 65535) return port;
	console.warn(`vite: ignoring invalid ${name}=${raw}`);
	return undefined;
}

const hostPort = envPort("THINKRAIL_PORT") ?? 24242;
const webPort = envPort("THINKRAIL_WEB_PORT");

const ENTITIES = /^decode-named-character-reference$/;
const domFreeEntities = createRequire(import.meta.url).resolve("decode-named-character-reference");

export default defineConfig(({ mode, command }) => {
	const profile = mode === "profile";
	const release = profile ? null : sourceMapRelease();
	return {
		plugins: [
			diffsStub(),
			react(),
			babel({ presets: [reactCompilerPreset()] }),
			tailwindcss(),
			...(release ? [posthogSourceMapUpload(release)] : []),
		],
		resolve: {
			alias: [
				{ find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
				...(profile ? [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }] : []),
				...(command === "serve" ? [{ find: ENTITIES, replacement: domFreeEntities }] : []),
			],
		},
		server: {
			port: webPort ?? 24269,
			strictPort: webPort !== undefined,
			proxy: {
				"/ws": {
					target: `ws://localhost:${hostPort}`,
					ws: true,
				},
				"/speech": {
					target: `ws://localhost:${hostPort}`,
					ws: true,
				},
				"/files": { target: `http://localhost:${hostPort}` },
				"/blob": { target: `http://localhost:${hostPort}` },
				"/fonts": { target: `http://localhost:${hostPort}` },
				"/extensions": { target: `http://localhost:${hostPort}` },
				"/attachments": { target: `http://localhost:${hostPort}` },
				"/images": { target: `http://localhost:${hostPort}` },
				"/view": { target: `http://localhost:${hostPort}` },
			},
		},
		optimizeDeps: { entries: ["index.html", "src/chat/composerPaste.worker.ts"] },
		worker: {
			format: "es",
			plugins: () => [
				diffsStub(),
				{
					name: "thinkrail:worker-entities",
					enforce: "pre",
					resolveId: (source) => (ENTITIES.test(source) ? domFreeEntities : null),
				},
			],
		},
		build: profile
			? { outDir: "dist-profile", minify: false }
			: { outDir: "dist", ...(release ? { sourcemap: "hidden" as const } : {}) },
	};
});
