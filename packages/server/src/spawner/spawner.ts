export interface PersonHostSpec {
	personId: string;
	osUser: string;
	socketPath: string;
	dataDir: string;
	env: Record<string, string>;
}

export type PersonHostStatus = "running" | "stopped" | "missing";

/** Starts, stops and reports one person's own host; every backend (OS user, container) implements it. */
export interface HostSpawner {
	readonly kind: string;
	/** Idempotent: provisions what is missing, starts the host if stopped, resolves once its socket is up. */
	ensure(spec: PersonHostSpec): Promise<{ socketPath: string }>;
	stop(personId: string): Promise<void>;
	status(personId: string): Promise<PersonHostStatus>;
}
