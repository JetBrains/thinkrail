import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { diffsStub } from "./diffsStub";
import { posthogSourceMapUpload, sourceMapRelease } from "./sourceMapUpload";
import { unbundledExtensions } from "./unbundledExtensions";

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

export default defineConfig(({ mode }) => {
	const profile = mode === "profile";
	const unbundled = mode === "unbundled";
	const gateway = mode === "gateway";
	const release = profile || unbundled || gateway ? null : sourceMapRelease();
	return {
		plugins: [
			diffsStub(),
			...(unbundled ? [unbundledExtensions()] : []),
			react(),
			babel({ presets: [reactCompilerPreset()] }),
			tailwindcss(),
			...(release ? [posthogSourceMapUpload(release)] : []),
		],
		resolve: {
			alias: [
				{
					find: /^@thinkrail\/extension-sdk\/(.+)$/,
					replacement: fileURLToPath(
						new URL("../../packages/extension-sdk/src/types/$1.ts", import.meta.url),
					),
				},
				{ find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
				...(profile ? [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }] : []),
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
				"/access": { target: `http://localhost:${hostPort}` },
			},
		},
		worker: { format: "es", plugins: () => [diffsStub()] },
		...(gateway ? { base: "/gateway/" } : {}),
		build: gateway
			? { outDir: "dist/gateway", rollupOptions: { input: "gateway.html" } }
			: {
					...(profile
						? { outDir: "dist-profile", minify: false }
						: unbundled
							? { outDir: "dist-unbundled" }
							: { outDir: "dist", ...(release ? { sourcemap: "hidden" as const } : {}) }),
					rollupOptions: {
						input: {
							main: fileURLToPath(new URL("./index.html", import.meta.url)),
							shell: fileURLToPath(new URL("./shell.html", import.meta.url)),
						},
					},
				},
	};
});
