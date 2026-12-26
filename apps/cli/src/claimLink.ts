import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AccessOwnerLink } from "@thinkrail/contracts";
import {
	dataDir,
	ownerLinkUrl,
	requestGatewayAdminLink,
	storedOwnerToken,
} from "@thinkrail/server";
import { isLoopbackUrl } from "@thinkrail/shared/loopback";
import { CLAIM_LINK_USAGE, parseClaimLinkArgs } from "./args";
import { renderQr } from "./qr";

/** Where a running `thinkrail serve` can be asked for a claim link, from this machine. */
export interface ServeRecord {
	pid: number;
	/** A loopback origin of the serving host. */
	url: string;
	/** The name its certificate is checked against when `url` is https. */
	serverName?: string;
}

const ACCESS_HEADER = { "X-ThinkRail-Request": "access" } as const;

const recordPath = (): string => join(dataDir(), "serve.json");

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function writeServeRecord(record: ServeRecord): void {
	writeFileSync(recordPath(), `${JSON.stringify(record)}\n`);
}

/** How the owner secret is sent to this computer's own host: straight to it, never through a proxy or a redirect. */
export const ownerRequest = (serverName?: string) => ({
	proxy: false as const,
	redirect: "error" as const,
	...(serverName ? { tls: { serverName } } : {}),
});

/** Removes the record if it is still this process's. */
export function removeServeRecord(pid: number): void {
	if (readServeRecord()?.pid === pid) rmSync(recordPath(), { force: true });
}

export function readServeRecord(): ServeRecord | null {
	try {
		const record = JSON.parse(readFileSync(recordPath(), "utf8")) as Partial<ServeRecord>;
		if (typeof record.pid !== "number" || typeof record.url !== "string") return null;
		return {
			pid: record.pid,
			url: record.url,
			...(typeof record.serverName === "string" ? { serverName: record.serverName } : {}),
		};
	} catch {
		return null;
	}
}

/** The `thinkrail serve` running with this data dir, if its record names a live process. */
export function runningServe(): ServeRecord | null {
	const record = readServeRecord();
	return record && alive(record.pid) ? record : null;
}

const LINK_WORDS = {
	claim: "Open it on the device that will own this host",
	join: "This host has an owner. Open the link on your own device to add it as the owner's",
	"admin-claim": "Open it on the device that will administer this team server",
	"admin-join":
		"This team server has an admin. Open the link on the admin's own device to add it as theirs",
} as const;

const NOTHING_RUNS =
	"No `thinkrail serve` or `thinkrail gateway` of this user runs with this data dir. For a team server, run this as root.";
const TEAM_SERVER_HINT = "For a team server, run this as root without --url.";

/** The link block `serve` and `claim-link` print: the link, until when it works, and its QR unless only this computer can open it. */
export async function claimLinkText(
	link: string,
	expiresAt: number,
	use: keyof typeof LINK_WORDS = "claim",
): Promise<string> {
	const until = new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return [
		`${use.replace("admin-", "")} → ${link}`,
		`${LINK_WORDS[use]} (once, until ${until}).`,
		isLoopbackUrl(new URL(link))
			? "This link opens only on this computer, so there is no QR code. For another device, start with --public or use Tailscale."
			: await renderQr(link),
	].join("\n");
}

export async function runClaimLink(argv: readonly string[]): Promise<number> {
	let options: ReturnType<typeof parseClaimLinkArgs>;
	try {
		options = parseClaimLinkArgs(argv);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		console.error(`\n${CLAIM_LINK_USAGE}`);
		return 1;
	}
	if (options.help) {
		console.log(CLAIM_LINK_USAGE);
		return 0;
	}
	if (!options.url) {
		try {
			const link = await requestGatewayAdminLink();
			if (link) {
				console.log(await claimLinkText(link.url, link.expiresAt, `admin-${link.kind}`));
				return 0;
			}
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			return 1;
		}
	}
	const ownerToken = storedOwnerToken();
	if (!ownerToken) {
		console.error(
			options.url
				? `No ThinkRail host has run with the data dir ${dataDir()}. ${TEAM_SERVER_HINT}`
				: NOTHING_RUNS,
		);
		return 1;
	}
	const target = options.url ? { url: options.url } : runningServe();
	if (!target) {
		console.error(NOTHING_RUNS);
		return 1;
	}
	const init = ownerRequest("serverName" in target ? target.serverName : undefined);
	try {
		const answer = await fetch(`${target.url}/access/whoami`, init);
		if (!answer.ok) {
			console.error(`No ThinkRail host answers at ${target.url}. ${TEAM_SERVER_HINT}`);
			return 1;
		}
		const who = (await answer.json()) as { publicUrls?: unknown };
		const response = await fetch(`${target.url}/access/owner-link`, {
			...init,
			method: "POST",
			headers: {
				...ACCESS_HEADER,
				Authorization: `Bearer ${ownerToken}`,
				"Content-Type": "application/json",
			},
			body: "{}",
		});
		if (response.status === 403) {
			console.error(`The host refused the owner token of the data dir ${dataDir()}.`);
			return 1;
		}
		if (!response.ok) {
			console.error(`The host answered ${response.status}.`);
			return 1;
		}
		const minted = (await response.json()) as AccessOwnerLink;
		const publicUrls = Array.isArray(who.publicUrls) ? who.publicUrls.filter(isString) : [];
		const origin = publicUrls[0] ?? target.url;
		console.log(await claimLinkText(ownerLinkUrl(origin, minted), minted.expiresAt, minted.kind));
		return 0;
	} catch (error) {
		console.error(`Could not reach the host at ${target.url}: ${String(error)}`);
		return 1;
	}
}

const isString = (value: unknown): value is string => typeof value === "string";
