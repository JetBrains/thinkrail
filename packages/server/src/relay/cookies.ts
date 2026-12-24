import { accessCookieNames } from "@thinkrail/contracts";

const CREDENTIAL_PREFIX = "tr_";

/** A nameless cookie (`=a=b`) reaches the next request as `a=b`, so its value is what names it. */
const cookieName = (cookie: string): string => /^[\s=]*([^=;\s]*)/.exec(cookie)?.[1] ?? "";

const isCredential = (cookie: string): boolean =>
	cookieName(cookie).toLowerCase().startsWith(CREDENTIAL_PREFIX);

export function belongsToHost(cookie: string, port: number): boolean {
	return (
		!isCredential(cookie) || Object.values(accessCookieNames(port)).includes(cookieName(cookie))
	);
}

export function cookiesForHost(header: string, port: number): string {
	return header
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part !== "" && belongsToHost(part, port))
		.join("; ");
}

export const credentialsOf = (cookies: string): string =>
	cookies.split("; ").filter(isCredential).join("; ");
