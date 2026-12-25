import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type BuildKind, bootHost, ownerUrl } from "@thinkrail/server";
import { spawnDetached } from "@thinkrail/shared/spawn";
import { printStartupMark } from "@thinkrail/shared/startupMark";
import { channel, posthogProjectKey, version } from "@thinkrail/shared/version";
import { type CliOptions, openOrigin, parseArgs, parseSubcommand, USAGE } from "./args";
import { runAttach } from "./attach";
import { openUiThenStartAttribution } from "./attributionReadiness";
import { BINARY_SOURCE_MAP_BASE } from "./binarySourceMap";
import { runClaimLink } from "./claimLink";
import { runGateway } from "./gateway";
import { runRelay, runRelayToken } from "./relay";
import { runServe } from "./serve";
import { runUninstall } from "./uninstall";
import { createCliHostUpdate, runUpdate } from "./update";

const DEFAULT_STATIC_DIR = resolve(import.meta.dir, "../../web/dist");

function openBrowser(url: string): void {
	const command =
		process.platform === "darwin"
			? ["open", url]
			: process.platform === "win32"
				? ["cmd", "/c", "start", "", url]
				: ["xdg-open", url];
	spawnDetached(command);
}

function staticDirOf(configured: string | undefined, bundled: string | undefined): string {
	const staticDir = configured ?? bundled ?? DEFAULT_STATIC_DIR;
	if (!existsSync(staticDir)) {
		console.warn(`Web app not found at ${staticDir} — run \`bun run build:web\` to build the UI.`);
	}
	return staticDir;
}

const hostUpdateFor = (build: BuildKind) =>
	createCliHostUpdate(build, channel, version, {
		platform: process.platform,
		execPath: process.execPath,
	});

async function bootstrap(build: BuildKind, bundledStaticDir: string | undefined): Promise<void> {
	const argv = Bun.argv.slice(2);
	const subcommand = parseSubcommand(argv);
	if (subcommand === "serve") {
		const exitCode = await runServe(argv.slice(1), {
			build,
			get staticDir() {
				return staticDirOf(process.env.THINKRAIL_STATIC_DIR, bundledStaticDir);
			},
			hostUpdate: hostUpdateFor(build),
		});
		if (exitCode !== null) process.exit(exitCode);
		return;
	}
	if (subcommand === "gateway") {
		const exitCode = await runGateway(argv.slice(1), {
			build,
			staticDir: staticDirOf(process.env.THINKRAIL_STATIC_DIR, bundledStaticDir),
		});
		if (exitCode !== null) process.exit(exitCode);
		return;
	}
	if (subcommand === "relay") {
		const exitCode = await runRelay(argv.slice(1), { build });
		if (exitCode !== null) process.exit(exitCode);
		return;
	}
	if (subcommand) {
		const exitCode =
			subcommand === "relay-token"
				? runRelayToken(argv.slice(1))
				: subcommand === "update"
					? await runUpdate(argv.slice(1), process.env, build)
					: subcommand === "claim-link"
						? await runClaimLink(argv.slice(1))
						: subcommand === "attach"
							? await runAttach(argv.slice(1))
							: await runUninstall(argv.slice(1), process.env);
		process.exit(exitCode);
	}

	let options: CliOptions;
	try {
		options = parseArgs(argv, process.env);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		console.error(`\n${USAGE}`);
		process.exit(1);
	}

	if (options.help) {
		console.log(USAGE);
		return;
	}

	if (options.version) {
		console.log(version);
		return;
	}

	const staticDir = staticDirOf(options.staticDir, bundledStaticDir);
	const hostUpdate = hostUpdateFor(build);
	const { server, port, requested, ownerToken } = await bootHost({
		port: options.port,
		host: options.host,
		portMode: "free",
		resolveShellEnv: true,
		staticDir,
		appVersion: version,
		...(options.verbose ? { verbose: true } : {}),
		analytics: {
			posthogApiKey: posthogProjectKey,
			channel,
			build,
			...(build === "binary" ? { remapBase: BINARY_SOURCE_MAP_BASE } : {}),
			mute: options.noAnalytics,
			...(options.open ? { openExternal: openBrowser } : {}),
		},
		...(hostUpdate ? { hostUpdate } : {}),
		...(options.projectDir ? { projectPath: resolve(process.cwd(), options.projectDir) } : {}),
	});
	if (port !== requested) {
		console.warn(`Port ${requested} is in use; using free port ${port}.`);
	}

	const url = openOrigin(options.host, port);
	const signedInUrl = ownerUrl(url, ownerToken);
	printStartupMark({ status: "host ready", endpoint: url });
	console.log(`thinkrail → ${signedInUrl}`);
	openUiThenStartAttribution(options.open, signedInUrl, openBrowser, server.startAttributionClaim);
}

/** `bundledStaticDir`: the web app this binary staged; the environment keeps only what the user set, as terminals and services inherit it. */
export async function launch(build: BuildKind, bundledStaticDir?: string): Promise<void> {
	try {
		await bootstrap(build, bundledStaticDir);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	}
}
