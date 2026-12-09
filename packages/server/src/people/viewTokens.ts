import { randomBytes } from "node:crypto";
import type { Principal } from "../access";

const OWNER_KEY = "owner";
const deviceKey = (deviceId: string): string => `device:${deviceId}`;

function viewKeyOf(principal: Principal): string | null {
	if (principal.kind === "owner") return OWNER_KEY;
	return principal.deviceId === undefined ? null : deviceKey(principal.deviceId);
}

/** One in-memory token per owner token or device, carried by cookie-less `/view/~<token>/…` URLs. */
export class ViewTokens {
	readonly #byKey = new Map<string, string>();
	readonly #byToken = new Map<string, string>();

	tokenFor(principal: Principal): string | null {
		const key = viewKeyOf(principal);
		if (key === null) return null;
		const held = this.#byKey.get(key);
		if (held) return held;
		const token = randomBytes(24).toString("base64url");
		this.#byKey.set(key, token);
		this.#byToken.set(token, key);
		return token;
	}

	/** `owner`, or the device id the token was given to; undefined for an unknown token. */
	holderOf(token: string): { readonly owner: true } | { readonly deviceId: string } | undefined {
		const key = this.#byToken.get(token);
		if (key === undefined) return undefined;
		return key === OWNER_KEY ? { owner: true } : { deviceId: key.slice("device:".length) };
	}

	dropOwner(): void {
		this.#drop(OWNER_KEY);
	}

	dropDevice(deviceId: string): void {
		this.#drop(deviceKey(deviceId));
	}

	#drop(key: string): void {
		const token = this.#byKey.get(key);
		if (token === undefined) return;
		this.#byKey.delete(key);
		this.#byToken.delete(token);
	}
}
