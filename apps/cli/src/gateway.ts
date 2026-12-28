import { type BuildKind, bootGateway, detectPublicIp, gatewayLinkUrl } from "@thinkrail/server";
import { errorCodeOf } from "@thinkrail/shared/codedError";
import { printStartupMark } from "@thinkrail/shared/startupMark";
import { version } from "@thinkrail/shared/version";
import { GATEWAY_USAGE, type GatewayCliOptions, parseGatewayArgs } from "./args";
import { claimLinkText } from "./claimLink";
import { type ServePlan, servePlan } from "./serve";

const ACME_DIRECTORY_ENV = "THINKRAIL_ACME_DIRECTORY";

export interface GatewayContext {
	build: BuildKind;
	staticDir: string;
}

/** `thinkrail gateway`: returns an exit code, or null while the gateway keeps running. */
export async function runGateway(
	argv: readonly string[],
	context: GatewayContext,
): Promise<number | null> {
	let options: GatewayCliOptions;
	let plan: ServePlan;
	try {
		options = parseGatewayArgs(argv);
		if (options.help) {
			console.log(GATEWAY_USAGE);
			return 0;
		}
		plan = servePlan(options, options.mode === "public" ? detectPublicIp() : null);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		console.error(`\n${GATEWAY_USAGE}`);
		return 1;
	}
	if (process.getuid?.() !== 0) {
		console.error(
			"thinkrail gateway runs as root: it creates one OS user per person and reaches each person's host through a socket only that user and root can open.",
		);
		return 1;
	}
	const thinkrailBinary = options.binary ?? (context.build === "binary" ? process.execPath : null);
	if (!thinkrailBinary) {
		console.error("Pass --binary <path>: the installed thinkrail executable people's hosts run.");
		return 1;
	}
	const acmeDirectory = process.env[ACME_DIRECTORY_ENV]?.trim();
	let gateway: Awaited<ReturnType<typeof bootGateway>>;
	try {
		gateway = await bootGateway({
			port: options.port,
			hostname: plan.hostname,
			hostPorts: options.hostPorts,
			llmPort: options.llmPort,
			staticDir: context.staticDir,
			thinkrailBinary,
			appVersion: version,
			publicUrls: plan.publicUrls,
			...(options.spawner ? { spawnerSetting: options.spawner } : {}),
			...(options.verbose ? { verbose: true } : {}),
			...(options.mode === "proxy" ? { behindProxy: true } : {}),
			...(options.mode === "public"
				? {
						acme: {
							identifiers: plan.identifiers,
							...(acmeDirectory ? { directoryUrl: acmeDirectory } : {}),
						},
					}
				: {}),
		});
	} catch (err) {
		const code = errorCodeOf(err);
		if (code !== "SPAWNER_INVALID_SPEC" && code !== "GATEWAY_STATE_UNREADABLE") throw err;
		console.error(err instanceof Error ? err.message : String(err));
		return 1;
	}
	const origin = plan.publicUrls[0] ?? plan.localUrl;
	printStartupMark({ status: "gateway ready", endpoint: origin });
	console.log(`thinkrail gateway → ${origin}/gateway/`);
	console.log(`fingerprint: ${gateway.fingerprint}`);
	for (const url of plan.publicUrls) console.log(`public URL: ${url}`);
	console.log(
		`people's hosts: ports ${options.hostPorts.first}-${options.hostPorts.last}, one each; open them in your firewall`,
	);
	console.log(`spawner: ${gateway.spawner}`);
	const claim = gateway.claimToken;
	console.log(
		claim
			? await claimLinkText(
					gatewayLinkUrl(origin, {
						kind: "claim",
						token: claim.token,
						linkFingerprint: gateway.linkFingerprint,
					}),
					claim.expiresAt,
					"admin-claim",
				)
			: `This gateway has an admin; invite people from ${origin}/gateway/. \`thinkrail claim-link\`, run here as root, prints a link that adds one more device for the admin.`,
	);
	return null;
}
