import { accessCookieNames } from "@thinkrail/contracts";

const CREDENTIAL_PREFIX = "tr_";

/** A nameless cookie (`=a=b`) reaches the next request as `a=b`, so its value is what names it. */
const cookieName = (cookie: string): string => /^[\s=]*([^=;\s]*)/.exec(cookie)?.[1] ?? "";

export function belongsToHost(cookie: string, port: number): boolean {
	const name = cookieName(cookie);
	return (
		!name.toLowerCase().startsWith(CREDENTIAL_PREFIX) ||
		Object.values(accessCookieNames(port)).includes(name)
	);
}

export function cookiesForHost(header: string, port: number): string {
	return header
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part !== "" && belongsToHost(part, port))
		.join("; ");
}
