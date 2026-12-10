const KNOWN_PUSH_HOSTS: ReadonlySet<string> = new Set([
	"web.push.apple.com",
	"fcm.googleapis.com",
	"updates.push.services.mozilla.com",
]);
const WNS_SUFFIX = ".notify.windows.com";

/** Whether an endpoint is on a browser vendor's push service (Apple, Google, Mozilla, Microsoft WNS). */
export function isKnownPushService(endpoint: string): boolean {
	if (!URL.canParse(endpoint)) return false;
	const url = new URL(endpoint);
	if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") {
		return false;
	}
	const host = url.hostname;
	return (
		KNOWN_PUSH_HOSTS.has(host) || (host.endsWith(WNS_SUFFIX) && host.length > WNS_SUFFIX.length)
	);
}
