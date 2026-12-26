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
	type GatewaySpawnerSetting,
} from "@thinkrail/contracts";
import { CodedError, errorCodeOf } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import { type GatewayLink, type PeopleState, signGatewayPrincipal } from "../people";
import { type HostSpawner, osUserForPerson, personQueue } from "../spawner";
import type { GatewaySpawner, HostBackend, SpawnerChoice } from "./spawnerSetting";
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
	/** Builds the backend of an earlier setting, for the hosts and accounts still under it; absent when the backend is fixed. */
	readonly choice?: Pick<SpawnerChoice, "build">;
	readonly store: GatewayStore;
	readonly people: () => PeopleState;
	/** Passed to every person's host (the gateway's public host names, so its request guard admits them). */
	readonly env: Readonly<Record<string, string>>;
	/** Where hosts of this spawner reach the model proxy: loopback, or a container network's host side it binds on first need. */
	readonly modelOrigin: (spawner: HostSpawner) => Promise<string>;
	/** How long a host may take to answer the gateway's own questions (10 s by default). */
	readonly answerTimeoutMs?: number;
}

/** A person's host as the gateway reaches it: its socket and the key that signs who a request is from. */
export interface ReachedHost {
	readonly socketPath: string;
	readonly link: GatewayLink;
	/** The model proxy's origin as this host reaches it; null when it could not be served there. */
	readonly modelOrigin: string | null;
}

const ANSWER_TIMEOUT_MS = 10_000;

const hostErrorOf = (error: unknown): GatewayHostError => {
	const code = errorCodeOf(error);
	return code && HOST_ERRORS.has(code) ? (code as GatewayHostError) : "GATEWAY_HOST_UNREACHABLE";
};

const personGone = () => new CodedError("GATEWAY_HOST_UNREACHABLE", "That person is gone.");
const hostClosed = () => new CodedError("GATEWAY_HOST_UNREACHABLE", "That host was stopped.");

const sameSetting = (
	a: GatewaySpawnerSetting | null | undefined,
	b: GatewaySpawnerSetting | null | undefined,
): boolean => Bun.deepEquals(a ?? null, b ?? null);

/** One host per person through the spawner: started on first need, reached over its socket, told the shared models. */
export class PersonHosts {
	readonly #options: PersonHostsOptions;
	#current: GatewaySpawner;
	/** One backend per setting used since the gateway started. */
	#backends: readonly GatewaySpawner[];
	/** One launch, stop or removal at a time per person, whatever backends they go to. */
	readonly #queue = personQueue();
	readonly #ready = new Map<string, ReachedHost>();
	readonly #starting = new Map<string, Promise<ReachedHost>>();
	readonly #errors = new Map<string, GatewayHostError>();

	constructor(options: PersonHostsOptions) {
		this.#options = options;
		this.#current = options.backend;
		this.#backends = [options.backend];
	}

	/** New hosts start under `backend` from now on; running ones keep theirs until restarted. */
	use(backend: GatewaySpawner): void {
		this.#current = backend;
		this.#backends = [
			backend,
			...this.#backends.filter((known) => !sameSetting(known.setting, backend.setting)),
		];
	}

	#backendFor(setting: GatewaySpawnerSetting): GatewaySpawner {
		const known = this.#backends.find((backend) => sameSetting(backend.setting, setting));
		if (known) return known;
		const { choice } = this.#options;
		if (!choice) throw new CodedError("SPAWNER_INVALID_SPEC", "this gateway's backend is fixed");
		const built = { backend: choice.build(setting), setting };
		this.#backends = [...this.#backends, built];
		return built;
	}

	/** The backend the person's host was last launched under and not yet seen stopped by; one that cannot be built throws, so nothing is decided without it. */
	#holder(personId: string): GatewaySpawner | undefined {
		const { host } = this.#options.store.hostPlaces(personId);
		return host ? this.#backendFor(host) : undefined;
	}

	/** The backend to launch under, recorded before anything is launched and only once it answers: an earlier one while the host still runs there, else the current one once the earlier confirmed the stop. */
	async #toLaunchUnder(personId: string): Promise<GatewaySpawner> {
		const holder = this.#holder(personId);
		if (holder && holder !== this.#current) {
			const { spawner } = holder.backend;
			if ((await spawner.status(personId)) === "running") return holder;
			await spawner.stop(personId);
			this.#options.store.hostStopped(personId);
		}
		const chosen = this.#current;
		if (chosen.setting) {
			const { spawner } = chosen.backend;
			await spawner.status(personId);
			this.#mustBeAllowed(personId);
			this.#options.store.hostLaunching(personId, chosen.setting, spawner.retire !== undefined);
		}
		return chosen;
	}

	/** Runs `close` after what is under way for the person, and ends their earlier start. */
	#close(personId: string, close: () => Promise<void>): Promise<void> {
		this.#ready.delete(personId);
		this.#starting.delete(personId);
		return this.#queue(personId, close);
	}

	#stop(personId: string): Promise<void> {
		return this.#close(personId, async () => {
			await (this.#holder(personId) ?? this.#current).backend.spawner.stop(personId);
			if (this.allowed(personId)) this.#options.store.hostStopped(personId);
		});
	}

	/** Whether the person may have a host: known, and no removal of theirs has begun. */
	allowed(personId: string): boolean {
		const { people, store } = this.#options;
		return people().store.person(personId) !== undefined && !store.isBeingRemoved(personId);
	}

	/** Whether an admin stopped the person's host and has not started it since: nothing else starts it. */
	held(personId: string): boolean {
		return this.#options.store.isHostHeld(personId);
	}

	#mustBeAllowed(personId: string): void {
		if (!this.allowed(personId)) throw personGone();
	}

	#link(personId: string): { readonly link: GatewayLink; readonly path: string } {
		const person = this.#options.people().store.person(personId);
		if (!person || !this.allowed(personId)) throw personGone();
		return this.#options.store.linkFor(personId, person.name);
	}

	async #launch(
		personId: string,
	): Promise<Omit<ReachedHost, "modelOrigin"> & Pick<HostBackend, "spawner">> {
		const { link, path } = this.#link(personId);
		const { backend } = await this.#toLaunchUnder(personId);
		this.#mustBeAllowed(personId);
		const osUser = osUserForPerson(personId);
		const { socketPath } = await backend.spawner.ensure({
			personId,
			osUser,
			socketPath: backend.personSocket(osUser),
			dataDir: backend.personDataDir(osUser),
			gatewaySecretFile: path,
			env: { ...this.#options.env },
		});
		return { spawner: backend.spawner, socketPath, link };
	}

	/** What a start answers once a close ended it: the host a restart or a newer request brings, never one of its own. */
	#later(personId: string): Promise<ReachedHost> {
		if (!this.allowed(personId)) return Promise.reject(personGone());
		const ready = this.#ready.get(personId);
		if (ready) return Promise.resolve(ready);
		return this.#starting.get(personId) ?? Promise.reject(hostClosed());
	}

	async #start(
		personId: string,
		overtaken: () => boolean,
		closed: Promise<void> | undefined,
	): Promise<ReachedHost> {
		try {
			await closed;
			if (overtaken()) return this.#later(personId);
			const { spawner, ...launched } = await this.#queue(personId, () => this.#launch(personId));
			const modelOrigin = await this.#options.modelOrigin(spawner).catch((error: unknown) => {
				log.warn("the model proxy could not be served where this host reaches it", error);
				return null;
			});
			const reached = { ...launched, modelOrigin };
			if (!overtaken()) {
				this.#ready.set(personId, reached);
				await this.pushModels(personId);
			}
			if (overtaken()) return this.#later(personId);
			this.#errors.delete(personId);
			return reached;
		} catch (error) {
			if (overtaken()) return this.#later(personId);
			this.#errors.set(personId, hostErrorOf(error));
			log.warn("a person's host could not be started", error);
			throw error;
		}
	}

	/** The person's running host, started (once, however many requests ask) when it is not known to run; refused while an admin's Stop holds. */
	reach(personId: string): Promise<ReachedHost> {
		return this.#reach(personId);
	}

	/** As `reach`; a start it makes waits for `closed` and fails with it. */
	#reach(personId: string, closed?: Promise<void>): Promise<ReachedHost> {
		if (!this.allowed(personId)) return Promise.reject(personGone());
		if (this.held(personId)) return Promise.reject(hostClosed());
		const ready = this.#ready.get(personId);
		if (ready) return Promise.resolve(ready);
		const pending = this.#starting.get(personId);
		if (pending) return pending;
		const isMine = () => this.#starting.get(personId) === host;
		const overtaken = () => !isMine() || !this.allowed(personId);
		const host: Promise<ReachedHost> = this.#start(personId, overtaken, closed).finally(() => {
			if (!isMine()) return;
			this.#starting.delete(personId);
			if (!this.allowed(personId)) this.#ready.delete(personId);
		});
		this.#starting.set(personId, host);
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

	#outdated(personId: string): Pick<GatewayHost, "outdated"> {
		const { host } = this.#options.store.hostPlaces(personId);
		return host && !sameSetting(host, this.#current.setting) ? { outdated: host } : {};
	}

	/** Only reads: an open admin page asks again and again. */
	async statusOf(personId: string): Promise<GatewayHost> {
		const held = this.held(personId) ? { held: true as const } : {};
		try {
			const { spawner } = (this.#holder(personId) ?? this.#current).backend;
			const status = await spawner.status(personId);
			const error = this.#errors.get(personId);
			return {
				personId,
				status,
				...(error && error !== "SPAWNER_UNSUPPORTED" ? { error } : {}),
				...(status === "running" ? this.#outdated(personId) : {}),
				...held,
			};
		} catch (error) {
			return {
				personId,
				status: null,
				error: hostErrorOf(error),
				...this.#outdated(personId),
				...held,
			};
		}
	}

	async act(personId: string, action: GatewayHostAction): Promise<void> {
		this.#options.store.holdHost(personId, action === "stop");
		if (action === "start") this.#ready.delete(personId);
		const closed = action === "start" ? undefined : this.#stop(personId);
		try {
			if (action !== "stop") await this.#reach(personId, closed);
		} finally {
			await closed;
		}
	}

	/** Ends a removed person's host and the rest of their account's access, under every backend that has something of theirs; their files stay for the admin to archive. */
	async retire(personId: string): Promise<void> {
		const { store } = this.#options;
		this.#errors.delete(personId);
		try {
			await this.#close(personId, async () => {
				const { host, accounts } = store.hostPlaces(personId);
				const other = host && !accounts.some((account) => sameSetting(account, host));
				const places = other ? [host, ...accounts] : accounts;
				const closing = (places.length > 0 ? places : [null]).map(async (setting) => {
					const { spawner } = (setting ? this.#backendFor(setting) : this.#current).backend;
					await (spawner.retire?.(personId) ?? spawner.stop(personId));
				});
				const failed = (await Promise.allSettled(closing)).find((end) => end.status === "rejected");
				if (failed) throw failed.reason;
				store.hostRetired(personId);
			});
		} catch (error) {
			log.error("a removed person's host or account could not be closed", error);
			throw error;
		}
	}

	#answerDeadline(): AbortSignal {
		return AbortSignal.timeout(this.#options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS);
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
				signal: this.#answerDeadline(),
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

	/** Asks the owner's host, as its owner, whether `visitor` holds a live grant there or opened a live invite; never cached, so a revocation counts at once. A host that no longer answers on its socket is ensured and asked once more. */
	async guestOf(owner: string, visitor: string, inviteId?: string): Promise<GatewayGuest> {
		const refused: GatewayGuest = { granted: false, invited: false };
		for (const mayRetry of [true, false]) {
			let reached: ReachedHost;
			try {
				reached = await this.reach(owner);
			} catch {
				return refused;
			}
			try {
				return (await this.#askGuest(reached, owner, visitor, inviteId)) ?? refused;
			} catch (error) {
				log.warn("a person's host could not be asked about a guest", error);
				const stale = this.#ready.get(owner) === reached;
				if (stale) this.forget(owner);
				const wanted = stale || this.#ready.has(owner) || this.#starting.has(owner);
				const silent = error instanceof Error && error.name === "TimeoutError";
				if (silent || !wanted || !mayRetry) return refused;
			}
		}
		return refused;
	}

	/** What the owner's host answers, or null when it refuses the question; throws when it cannot be asked. */
	async #askGuest(
		reached: ReachedHost,
		owner: string,
		visitor: string,
		inviteId: string | undefined,
	): Promise<GatewayGuest | null> {
		const query = new URLSearchParams({ person: visitor });
		if (inviteId) query.set("invite", inviteId);
		const head = { method: "GET", path: `${GATEWAY_GUEST_ROUTE}?${query}` };
		const answer = await fetch(`http://localhost${head.path}`, {
			unix: reached.socketPath,
			redirect: "manual",
			signal: this.#answerDeadline(),
			headers: {
				[GATEWAY_PRINCIPAL_HEADER]: signGatewayPrincipal(reached.link.secret, head, owner),
			},
		});
		if (!answer.ok) return null;
		const body = (await answer.json()) as Partial<GatewayGuest>;
		return { granted: body.granted === true, invited: body.invited === true };
	}

	async pushAll(): Promise<void> {
		await Promise.all([...this.#ready.keys()].map((personId) => this.pushModels(personId)));
	}
}
