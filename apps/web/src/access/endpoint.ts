import { ACCESS_ROUTE, CLAIM_PATH, JOIN_PATH } from "@thinkrail/contracts";

/** Where this page's access flows live: a host's own `/access/*`, or a team gateway's. */
export interface AccessEndpoint {
	readonly route: string;
	readonly claimPath: string;
	readonly joinPath: string;
	/** Where the page goes once it is signed in. */
	readonly home: string;
}

let current: AccessEndpoint = {
	route: ACCESS_ROUTE,
	claimPath: CLAIM_PATH,
	joinPath: JOIN_PATH,
	home: "/",
};

/** Points the access flows at another node's routes; the gateway's page sets it once, before `bootAccess`. */
export function setAccessEndpoint(endpoint: AccessEndpoint): void {
	current = endpoint;
}

export const accessEndpoint = (): AccessEndpoint => current;
