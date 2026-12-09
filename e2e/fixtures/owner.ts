import { writeFileSync } from "node:fs";
import { accessCookieNames, OWNER_TOKEN_PARAM } from "@thinkrail/contracts";
import { E2E_OWNER_STORAGE_STATE, E2E_OWNER_TOKEN } from "./paths";

/** The host environment that makes `E2E_OWNER_TOKEN` a host's owner token. */
export const OWNER_TOKEN_HOST_ENV = { THINKRAIL_OWNER_TOKEN: E2E_OWNER_TOKEN } as const;

/** The launcher's link to the host at `origin`: opening it signs the page in as the owner. */
export function ownerUrl(origin: string): string {
	return `${origin}/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(E2E_OWNER_TOKEN)}`;
}

/**
 * Opens `ownerUrl(baseURL)` as a launcher would and keeps the owner-session cookie it sets in
 * `E2E_OWNER_STORAGE_STATE`, which every Playwright context starts from.
 */
export async function writeOwnerStorageState(baseURL: string): Promise<void> {
	const origin = new URL(baseURL);
	const response = await fetch(ownerUrl(origin.origin), { redirect: "manual" });
	const name = accessCookieNames(Number(origin.port)).owner;
	const pair = response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(";")[0] ?? "")
		.find((cookie) => cookie.startsWith(`${name}=`));
	if (!pair)
		throw new Error(`the host at ${origin.origin} set no ${name} cookie for the owner link`);
	const state = {
		cookies: [
			{
				name,
				value: pair.slice(name.length + 1),
				domain: origin.hostname,
				path: "/",
				expires: -1,
				httpOnly: true,
				secure: false,
				sameSite: "Strict" as const,
			},
		],
		origins: [],
	};
	writeFileSync(E2E_OWNER_STORAGE_STATE, JSON.stringify(state));
}

/** A context state without any credential: an anonymous browser. */
export const ANONYMOUS_STORAGE_STATE = { cookies: [], origins: [] };
