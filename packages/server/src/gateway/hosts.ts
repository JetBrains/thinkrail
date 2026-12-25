import {
	GATEWAY_GUEST_ROUTE,
	GATEWAY_LLM_ROUTE,
	GATEWAY_MODELS_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayGuest,
	type GatewayHost,
	type GatewayHostAction,
	type GatewayHostError,
	type GatewayModelsPush,
} from "@thinkrail/contracts";
import { CodedError, errorCodeOf } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import { type GatewayLink, type PeopleState, signGatewayPrincipal } from "../people";
import { type HostSpawner, isSpawnerKind, osUserForPerson } from "../spawner";
import type { GatewaySpawner } from "./spawnerSetting";
import type { GatewayStore } from "./store";

const log = logger("gateway");
const HOST_ERRORS: ReadonlySet<string> = new Set<GatewayHostError>([
	"SPAWNER_UNSUPPORTED",
	"SPAWNER_INVALID_SPEC",
	"SPAWNER_COMMAND_FAILED",
	"SPAWNER_START_TIMEOUT",
	"SPAWNER_HOME_OPEN",
	"GATEWAY_HOST_UNREACHABLE",
]);

export interface PersonHostsOptions {
	/** The backend new hosts start under, with where it keeps each person's socket and data directory. */
	readonly backend: GatewaySpawner;
	readonly store: GatewayStore;
	readonly people: () => PeopleState;
	/** Passed to every person's host (the gateway's public host names, so its request guard admits them). */
	readonly env: Readonly<Record<string, string>>;
	/** Where hosts of this spawner reach the model proxy: loopback, or a container network's host side it binds on first need. */
	readonly modelOrigin: (spawner: HostSpawner) => Promise<string>;
}

/** A person's host as the gateway reaches it: its socket and the key that signs who a request is from. */
export interface ReachedHost {
	readonly socketPath: string;
	readonly link: GatewayLink;
	/** The model proxy's origin as this host reaches it; null when it could not be served there. */
	readonly modelOrigin: string | null;
}

const hostErrorOf = (error: unknown): GatewayHostError => {
	const code = errorCodeOf(error);
	return code && HOST_ERRORS.has(code) ? (code as GatewayHostError) : "GATEWAY_HOST_UNREACHABLE";
};

const personGone = () => new CodedError("GATEWAY_HOST_UNREACHABLE", "That person is gone.");

/** One host per person through the spawner: started on first need, reached over its socket, told the shared models. */
export class PersonHosts {
	readonly #options: PersonHostsOptions;
	#backend: GatewaySpawner;
	readonly #startedBy = new Map<string, GatewaySpawner>();
	readonly #ready = new Map<string, ReachedHost>();
	readonly #starting = new Map<
		string,
		{ readonly backend: GatewaySpawner; readonly host: Promise<ReachedHost> }
	>();
	readonly #errors = new Map<string, GatewayHostError>();

	constructor(options: PersonHostsOptions) {
		this.#options = options;
		this.#backend = options.backend;
	}

	/** New hosts start under `backend` from now on; running ones keep theirs until restarted. */
	use(backend: GatewaySpawner): void {
		this.#backend = backend;
	}

	#backendOf(personId: string): GatewaySpawner {
		return this.#starting.get(personId)?.backend ?? this.#startedBy.get(personId) ?? this.#backend;
	}

	async #stop(personId: string): Promise<void> {
		this.#ready.delete(personId);
		await this.#backendOf(personId).spawner.stop(personId);
		this.#startedBy.delete(personId);
	}

	/** Whether the person may have a host: known, and no removal of theirs has begun. */
	allowed(personId: string): boolean {
		const { people, store } = this.#options;
		return people().store.person(personId) !== undefined && !store.isBeingRemoved(personId);
	}

	#link(personId: string): { readonly link: GatewayLink; readonly path: string } {
		const person = this.#options.people().store.person(personId);
		if (!person || !this.allowed(personId)) throw personGone();
		return this.#options.store.linkFor(personId, person.name);
	}

	async #start(personId: string, backend: GatewaySpawner): Promise<ReachedHost> {
		const osUser = osUserForPerson(personId);
		try {
			const { link, path } = this.#link(personId);
			const { socketPath } = await backend.spawner.ensure({
				personId,
				osUser,
				socketPath: backend.personSocket(osUser),
				dataDir: backend.personDataDir(osUser),
				gatewaySecretFile: path,
				env: { ...this.#options.env },
			});
			this.#startedBy.set(personId, backend);
			const modelOrigin = await this.#options
				.modelOrigin(backend.spawner)
				.catch((error: unknown) => {
					log.warn("the model proxy could not be served where this host reaches it", error);
					return null;
				});
			const reached = { socketPath, link, modelOrigin };
			if (this.allowed(personId)) this.#ready.set(personId, reached);
			await this.pushModels(personId);
			if (!this.allowed(personId)) throw personGone();
			this.#errors.delete(personId);
			return reached;
		} catch (error) {
			this.#errors.set(personId, hostErrorOf(error));
			log.warn("a person's host could not be started", error);
			throw error;
		}
	}

	/** The person's running host, started (once, however many requests ask) when it is not known to run. */
	reach(personId: string): Promise<ReachedHost> {
		const ready = this.#ready.get(personId);
		if (ready) return Promise.resolve(ready);
		const pending = this.#starting.get(personId);
		if (pending) return pending.host;
		const backend = this.#backendOf(personId);
		const host = this.#start(personId, backend).finally(() => this.#starting.delete(personId));
		this.#starting.set(personId, { backend, host });
		return host;
	}

	/** The person's host as it was last reached, or undefined when it is not known to run: this never starts one. */
	running(personId: string): ReachedHost | undefined {
		return this.#ready.get(personId);
	}

	/** The host stopped answering on its socket; the next request ensures it again. */
	forget(personId: string): void {
		this.#ready.delete(personId);
	}

	async statusOf(personId: string): Promise<GatewayHost> {
		try {
			const { spawner } = this.#backendOf(personId);
			const status = await spawner.status(personId);
			if (status !== "running") {
				this.#ready.delete(personId);
				this.#startedBy.delete(personId);
			}
			const error = this.#errors.get(personId);
			const running = status === "running" && this.#startedBy.has(personId);
			return {
				personId,
				status,
				...(error ? { error } : {}),
				...(running && isSpawnerKind(spawner.kind) ? { spawner: spawner.kind } : {}),
			};
		} catch (error) {
			return { personId, status: null, error: hostErrorOf(error) };
		}
	}

	async act(personId: string, action: GatewayHostAction): Promise<void> {
		if (action !== "start") await this.#stop(personId);
		if (action !== "stop") {
			this.#ready.delete(personId);
			await this.reach(personId);
		}
	}

	/** Ends a removed person's host and the rest of their account's access; their files stay for the admin to archive. */
	async retire(personId: string): Promise<void> {
		const { spawner } = this.#backendOf(personId);
		this.#errors.delete(personId);
		this.#ready.delete(personId);
		try {
			await (spawner.retire?.(personId) ?? spawner.stop(personId));
			this.#startedBy.delete(personId);
		} catch (error) {
			log.error("a removed person's host or account could not be closed", error);
			throw error;
		}
	}

	/** Hands the person's running host the shared providers with their token, or none while it is revoked. */
	async pushModels(personId: string): Promise<void> {
		const reached = this.#ready.get(personId);
		if (!reached) return;
		const { store } = this.#options;
		const { modelOrigin } = reached;
		const token = store.tokenFor(personId);
		const push: GatewayModelsPush = {
			providers:
				token && modelOrigin
					? store.providers().map((provider) => ({
							id: provider.id,
							name: provider.name,
							kind: provider.kind,
							baseUrl: `${modelOrigin}${GATEWAY_LLM_ROUTE}${provider.id}`,
							apiKey: token,
							models: provider.models,
						}))
					: [],
		};
		const head = { method: "PUT", path: GATEWAY_MODELS_ROUTE };
		try {
			const answer = await fetch(`http://localhost${GATEWAY_MODELS_ROUTE}`, {
				unix: reached.socketPath,
				method: head.method,
				redirect: "manual",
				headers: {
					"Content-Type": "application/json",
					[GATEWAY_PRINCIPAL_HEADER]: signGatewayPrincipal(reached.link.secret, head, personId),
				},
				body: JSON.stringify(push),
			});
			if (!answer.ok) log.warn(`a person's host refused the shared models (${answer.status})`);
		} catch (error) {
			log.warn("a person's host could not be given the shared models", error);
		}
	}

	/** Asks the owner's host, as its owner, whether `visitor` holds a live grant there or opened a live invite; never cached, so a revocation counts at once. */
	async guestOf(owner: string, visitor: string, inviteId?: string): Promise<GatewayGuest> {
		const refused: GatewayGuest = { granted: false, invited: false };
		let reached: ReachedHost;
		try {
			reached = await this.reach(owner);
		} catch {
			return refused;
		}
		const query = new URLSearchParams({ person: visitor });
		if (inviteId) query.set("invite", inviteId);
		const head = { method: "GET", path: `${GATEWAY_GUEST_ROUTE}?${query}` };
		try {
			const answer = await fetch(`http://localhost${head.path}`, {
				unix: reached.socketPath,
				redirect: "manual",
				headers: {
					[GATEWAY_PRINCIPAL_HEADER]: signGatewayPrincipal(reached.link.secret, head, owner),
				},
			});
			if (!answer.ok) return refused;
			const body = (await answer.json()) as Partial<GatewayGuest>;
			return { granted: body.granted === true, invited: body.invited === true };
		} catch (error) {
			this.forget(owner);
			log.warn("a person's host could not be asked about a guest", error);
			return refused;
		}
	}

	async pushAll(): Promise<void> {
		await Promise.all([...this.#ready.keys()].map((personId) => this.pushModels(personId)));
	}
}
