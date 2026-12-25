export interface PersonHostSpec {
	personId: string;
	osUser: string;
	/** Where the person's host binds its socket, in a directory they control; never connected to by this name. */
	socketPath: string;
	dataDir: string;
	/** The gateway's own copy of the person's gateway link, installed in a root-owned directory for the host to read. */
	gatewaySecretFile: string;
	env: Record<string, string>;
}

export type PersonHostStatus = "running" | "stopped" | "missing";

/** Starts, stops and reports one person's own host; every backend (OS user, container) implements it. */
export interface HostSpawner {
	readonly kind: string;
	/**
	 * Idempotent: provisions what is missing, starts the host if stopped, resolves once its socket is up, with
	 * the path the gateway connects to, which the person can neither replace nor redirect.
	 */
	ensure(spec: PersonHostSpec): Promise<{ socketPath: string }>;
	stop(personId: string): Promise<void>;
	/** Stops a removed person's host for good, after any `ensure` under way, and closes what else lets them run anything here, keeping their files; absent, `stop` is enough. */
	retire?(personId: string): Promise<void>;
	status(personId: string): Promise<PersonHostStatus>;
	/** The address on this machine its hosts reach it at when that is not loopback (a container network's host side); absent for hosts that share loopback. */
	hostAddress?(): Promise<string>;
}
