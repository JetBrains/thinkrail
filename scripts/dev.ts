#!/usr/bin/env bun

import { randomBytes } from "node:crypto";
import { OWNER_TOKEN_PARAM } from "@thinkrail/contracts";
import { findFreePort, parsePort } from "@thinkrail/shared/freePort";
import { printStartupMark } from "@thinkrail/shared/startupMark";

const host = process.env.THINKRAIL_HOST ?? "localhost";
const rawPort = process.env.THINKRAIL_PORT;
const preferred = parsePort(rawPort) ?? 24242;
if (rawPort !== undefined && parsePort(rawPort) === undefined) {
	console.warn(`thinkrail dev: ignoring invalid THINKRAIL_PORT=${rawPort}; using ${preferred}`);
}
const port = await findFreePort(preferred, host);
if (port !== preferred) {
	console.log(`thinkrail dev: host port ${preferred} is in use → using ${port}`);
}
const webPort = await findFreePort(24269, host);

const openHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
const webUrl = `http://${openHost}:${webPort}/`;
const ownerToken =
	process.env.THINKRAIL_OWNER_TOKEN?.trim() || randomBytes(32).toString("base64url");
const ownerUrl = `${webUrl}?${OWNER_TOKEN_PARAM}=${encodeURIComponent(ownerToken)}`;
printStartupMark({ status: "starting", endpoint: webUrl });
console.log(`thinkrail dev: ${ownerUrl}`);

const turbo = Bun.spawn(
	["bunx", "turbo", "run", "dev", "--filter=@thinkrail/web", "--filter=@thinkrail/server"],
	{
		env: {
			...process.env,
			THINKRAIL_PORT: String(port),
			THINKRAIL_WEB_PORT: String(webPort),
			THINKRAIL_OWNER_TOKEN: ownerToken,
		},
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
	},
);

const stop = (): void => {
	turbo.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

void openWhenReady(webUrl, ownerUrl);

process.exit(await turbo.exited);

async function openWhenReady(url: string, signedInUrl: string): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		try {
			await fetch(url);
			openBrowser(signedInUrl);
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
}

function openBrowser(url: string): void {
	const command =
		process.platform === "darwin"
			? ["open", url]
			: process.platform === "win32"
				? ["cmd", "/c", "start", "", url]
				: ["xdg-open", url];
	try {
		Bun.spawn(command, { stdout: "ignore", stderr: "ignore" }).unref();
	} catch {}
}
