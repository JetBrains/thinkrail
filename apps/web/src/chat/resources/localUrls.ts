const LOCAL_URL =
	/\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})(?!\w)(\/[^\s"'`<>()[\]{}]*)?/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const WILDCARD_HOSTS = new Set(["0.0.0.0", "[::]"]);

export interface TextPart {
	start: number;
	text: string;
	href?: string;
}

export function localUrlParts(text: string): TextPart[] {
	const parts: TextPart[] = [];
	let end = 0;
	for (const match of text.matchAll(LOCAL_URL)) {
		const host = match[1] ?? "";
		const port = Number(match[2]);
		if (port < 1 || port > 65535) continue;
		const url = match[0].replace(TRAILING_PUNCTUATION, "");
		if (match.index > end) parts.push({ start: end, text: text.slice(end, match.index) });
		const href = WILDCARD_HOSTS.has(host) ? url.replace(host, "localhost") : url;
		parts.push({ start: match.index, text: url, href });
		end = match.index + url.length;
	}
	if (end < text.length) parts.push({ start: end, text: text.slice(end) });
	return parts;
}
