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
import { type HostSpawner, osUserForPerson } from "../spawner";
import type { GatewayStore } from "./store";

const log = logger("gateway");
const HOST_ERRORS: ReadonlySet<string> = new Set<GatewayHostError>([
	"SPAWNER_UNSUPPORTED",
	"SPAWNER_INVALID_SPEC",
	"SPAWNER_COMMAND_FAILED",
	"SPAWNER_START_TIMEOUT",
	"GATEWAY_HOST_UNREACHABLE",
]);

export interface PersonHostsOptions {
	readonly spawner: HostSpawner;
	readonly store: GatewayStore;
	readonly people: () => PeopleState;
	/** Each person's host data directory, by their OS user. */
	readonly dataDirFor: (osUser: string) => string;
	/** Each person's host socket, by their OS user; where it lives is the spawner backend's. */
	readonly socketFor: (osUser: string) => string;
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

/** One host per person through the spawner: started on first need, reached over its socket, told the shared models. */
export class PersonHosts {
	readonly #options: PersonHostsOptions;
	readonly #ready = new Map<string, ReachedHost>();
	readonly #starting = new Map<string, Promise<ReachedHost>>();
	readonly #errors = new Map<string, GatewayHostError>();

	constructor(options: PersonHostsOptions) {
		this.#options = options;
	}

	#link(personId: string): { readonly link: GatewayLink; readonly path: string } {
		const person = this.#options.people().store.person(personId);
		if (!person) throw new CodedError("GATEWAY_HOST_UNREACHABLE", "That person is gone.");
		return this.#options.store.linkFor(personId, person.name);
	}

	async #start(personId: string): Promise<ReachedHost> {
		const { link, path } = this.#link(personId);
		const osUser = osUserForPerson(personId);
		try {
			const { spawner } = this.#options;
			const { socketPath } = await spawner.ensure({
				personId,
				osUser,
				socketPath: this.#options.socketFor(osUser),
				dataDir: this.#options.dataDirFor(osUser),
				gatewaySecretFile: path,
				env: { ...this.#options.env },
			});
			const modelOrigin = await this.#options.modelOrigin(spawner).catch((error: unknown) => {
				log.warn("the model proxy could not be served where this host reaches it", error);
				return null;
			});
			const reached = { socketPath, link, modelOrigin };
			this.#ready.set(personId, reached);
			this.#errors.delete(personId);
			await this.pushModels(personId);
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
		if (pending) return pending;
		const started = this.#start(personId).finally(() => this.#starting.delete(personId));
		this.#starting.set(personId, started);
		return started;
	}

	/** The host stopped answering on its socket; the next request ensures it again. */
	forget(personId: string): void {
		this.#ready.delete(personId);
	}

	async statusOf(personId: string): Promise<GatewayHost> {
		try {
			const status = await this.#options.spawner.status(personId);
			if (status !== "running") this.#ready.delete(personId);
			const error = this.#errors.get(personId);
			return { personId, status, ...(error ? { error } : {}) };
		} catch (error) {
			return { personId, status: null, error: hostErrorOf(error) };
		}
	}

	async act(personId: string, action: GatewayHostAction): Promise<void> {
		if (action !== "start") {
			this.#ready.delete(personId);
			await this.#options.spawner.stop(personId);
		}
		if (action !== "stop") {
			this.#ready.delete(personId);
			await this.reach(personId);
		}
	}

	/** Stops a removed person's host; their OS account and data stay for the admin to archive. */
	async retire(personId: string): Promise<void> {
		this.#ready.delete(personId);
		this.#errors.delete(personId);
		try {
			await this.#options.spawner.stop(personId);
		} catch (error) {
			log.warn("a removed person's host could not be stopped", error);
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
				headers: {
					[GATEWAY_PRINCIPAL_HEADER]: signGatewayPrincipal(reached.link.secret, head, owner),
				},
			});
			if (!answer.ok) return refused;
			const body = (await answer.json()) as Partial<GatewayGuest>;
			return { granted: body.granted === true, invited: body.invited === true };
		} catch (error) {
			log.warn("a person's host could not be asked about a guest", error);
			return refused;
		}
	}

	async pushAll(): Promise<void> {
		await Promise.all([...this.#ready.keys()].map((personId) => this.pushModels(personId)));
	}
}
