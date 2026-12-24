import { accessCookieNames } from "@thinkrail/contracts";

const CREDENTIAL_PREFIX = "tr_";

/** A nameless cookie (`=a=b`) reaches the next request as `a=b`, so its value is what names it. */
const cookieName = (cookie: string): string => /^[\s=]*([^=;\s]*)/.exec(cookie)?.[1] ?? "";

const isCredential = (cookie: string): boolean =>
	cookieName(cookie).toLowerCase().startsWith(CREDENTIAL_PREFIX);

/** Whether the host on `port` may read and set this cookie: any that is not another host's credential. */
export function belongsToHost(cookie: string, port: number): boolean {
	return (
		!isCredential(cookie) || Object.values(accessCookieNames(port)).includes(cookieName(cookie))
	);
}

/** The `Cookie` header for the host on `port`, without the credentials of the other hosts on this address. */
export function cookiesForHost(header: string, port: number): string {
	return header
		.split(";")
		.map((part) => part.trim())
		.filter((part) => part !== "" && belongsToHost(part, port))
		.join("; ");
}

/** The credentials in a header `cookiesForHost` made; empty when it holds none. */
export const credentialsOf = (cookies: string): string =>
	cookies.split("; ").filter(isCredential).join("; ");
