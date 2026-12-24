const LOOPBACK = /^(?:(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}|::1)$/i;

/** Whether `address` is this machine's loopback, the only peer whose forwarded headers are trusted. */
export function isLoopback(address: string | undefined): boolean {
	return address !== undefined && LOOPBACK.test(address);
}

function firstValue(header: string | null): string | undefined {
	const value = header?.split(",")[0]?.trim();
	return value ? value : undefined;
}

function lastValue(header: string | null): string | undefined {
	const value = header?.split(",").at(-1)?.trim();
	return value ? value : undefined;
}

function forwardedUrl(req: Request, url: URL): URL {
	const forwardedProto = firstValue(req.headers.get("x-forwarded-proto"))?.toLowerCase();
	const proto =
		forwardedProto === "https" || forwardedProto === "http"
			? forwardedProto
			: url.protocol.slice(0, -1);
	const host = firstValue(req.headers.get("x-forwarded-host")) ?? url.host;
	try {
		const forwarded = new URL(`${proto}://${host}`);
		forwarded.pathname = url.pathname;
		forwarded.search = url.search;
		return forwarded;
	} catch {
		return url;
	}
}

/** A request as the browser made it, which a reverse proxy may have relayed. */
export interface ForwardedRequest {
	/** The URL the browser used: cookies' `Secure`, redirects and page policies follow it. */
	readonly url: URL;
	/** Whom rate limits count against. */
	readonly address: string;
	/** The headers the request guard checks, with the Host the browser sent. */
	readonly headers: Headers;
}

/** Behind a trusted proxy (`trustProxy` and a loopback peer), the forwarded scheme, host and client; else the request itself. */
export function forwardedRequest(
	req: Request,
	peer: string | undefined,
	trustProxy: boolean,
): ForwardedRequest {
	const url = new URL(req.url);
	if (!trustProxy || !isLoopback(peer)) {
		return { url, address: peer ?? "unknown", headers: req.headers };
	}
	const forwarded = forwardedUrl(req, url);
	const headers = new Headers(req.headers);
	headers.set("host", forwarded.host);
	return {
		url: forwarded,
		address: lastValue(req.headers.get("x-forwarded-for")) ?? peer ?? "unknown",
		headers,
	};
}
