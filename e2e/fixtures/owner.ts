import { OWNER_COOKIE } from "@thinkrail/contracts";
import { E2E_OWNER_TOKEN } from "./paths";

/** The host environment that makes `E2E_OWNER_TOKEN` a host's owner token. */
export const OWNER_TOKEN_HOST_ENV = { THINKRAIL_OWNER_TOKEN: E2E_OWNER_TOKEN } as const;

/** A context state holding the owner cookie for `baseURL`'s host, which every lane's context starts with. */
export function ownerStorageState(baseURL: string) {
	return {
		cookies: [
			{
				name: OWNER_COOKIE,
				value: E2E_OWNER_TOKEN,
				domain: new URL(baseURL).hostname,
				path: "/",
				expires: -1,
				httpOnly: true,
				secure: false,
				sameSite: "Strict" as const,
			},
		],
		origins: [],
	};
}

/** A context state without any credential: an anonymous browser. */
export const ANONYMOUS_STORAGE_STATE = { cookies: [], origins: [] };
