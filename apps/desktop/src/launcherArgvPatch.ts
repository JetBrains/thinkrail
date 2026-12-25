import { join } from "node:path";

const WORKER_CALL = "new Worker(appEntrypointPath, {});";
const WORKER_CALL_WITH_ARGV = "new Worker(appEntrypointPath, { argv: process.argv.slice(2) });";

export function patchElectrobunLauncherArgv(source: string): string {
	if (source.includes(WORKER_CALL_WITH_ARGV)) return source;
	const matches = source.split(WORKER_CALL).length - 1;
	if (matches !== 1) {
		throw new Error(
			`Electrobun launcher main.js has ${matches} expected worker calls; update the argv patch`,
		);
	}
	return source.replace(WORKER_CALL, WORKER_CALL_WITH_ARGV);
}

export function launcherMainJsPath(bundlePath: string, os: string): string {
	return os === "macos"
		? join(`${bundlePath}.app`, "Contents", "Resources", "main.js")
		: join(bundlePath, "Resources", "main.js");
}
