import { isLoopbackAddress } from "@thinkrail/shared/loopback";

export interface ServeIdentity {
	loginName: string;
	displayName: string;
	profilePicUrl?: string;
}

const ENCODED_WORD = /=\?([^?]+)\?([qQ])\?([^?]*)\?=/g;

function qBytes(payload: string): Uint8Array | null {
	const bytes: number[] = [];
	for (let i = 0; i < payload.length; i++) {
		const char = payload[i];
		if (char === "_") bytes.push(0x20);
		else if (char === "=") {
			const hex = payload.slice(i + 1, i + 3);
			if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
			bytes.push(Number.parseInt(hex, 16));
			i += 2;
		} else bytes.push(payload.charCodeAt(i));
	}
	return Uint8Array.from(bytes);
}

function decodeHeaderValue(value: string): string | null {
	if (!value.includes("=?")) return value;
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let failed = false;
	const decoded = value
		.replace(/\?=\s+=\?/g, "?==?")
		.replace(ENCODED_WORD, (_word, charset: string, _encoding: string, payload: string) => {
			const bytes = charset.toLowerCase() === "utf-8" ? qBytes(payload) : null;
			try {
				if (bytes) return decoder.decode(bytes);
			} catch {}
			failed = true;
			return "";
		});
	return failed ? null : decoded;
}

function header(headers: Headers, name: string): string {
	const value = headers.get(name);
	return value === null ? "" : (decodeHeaderValue(value.trim()) ?? "");
}

/** The tailnet login `tailscale serve` vouches for, trusted only from a loopback TCP peer. */
export function identityFromServeHeaders(
	headers: Headers,
	remoteAddress: string | null | undefined,
): ServeIdentity | null {
	if (!remoteAddress || !isLoopbackAddress(remoteAddress)) return null;
	if (headers.has("Tailscale-Funnel-Request")) return null;
	const loginName = header(headers, "Tailscale-User-Login");
	if (!loginName) return null;
	const profilePicUrl = header(headers, "Tailscale-User-Profile-Pic");
	return {
		loginName,
		displayName: header(headers, "Tailscale-User-Name") || loginName,
		...(profilePicUrl ? { profilePicUrl } : {}),
	};
}
