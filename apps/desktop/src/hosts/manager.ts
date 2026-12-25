import { userInfo } from "node:os";
import {
	type EntryPoint,
	type HostLink,
	type HostLinkOptions,
	type HostLinkState,
	openHostLink,
	type PairedHost,
	PairingError,
	pairDevice,
	requestHostUpdate,
	serveEntryPoint,
} from "@thinkrail/channel/link";
import {
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	ACCESS_REQUEST_HEADER,
	ACCESS_ROUTE,
	type AccessOwnerLink,
	type AccessWhoami,
	base64UrlToBytes,
	type ChannelRelease,
	CLAIM_PATH,
	hostIdOfDigest,
	JOIN_PATH,
	type ShellAddError,
	type ShellAdding,
	type ShellAddResult,
	type ShellHost,
	type ShellHostMismatch,
	type ShellHostStatus,
	type ShellLinkInput,
	type ShellSshOptions,
	type ShellState,
	type ShellUpdateOutcome,
} from "@thinkrail/contracts";
import { type DeviceIdentity, loadDeviceIdentity, newDeviceIdentity } from "./deviceKeys";
import { olderRelease } from "./release";
import {
	type BootstrappedHost,
	bootstrapOverSsh,
	SshBootstrapError,
	type SshProcess,
	type SshRunner,
	sshConfigHosts,
	systemSshRunner,
	tunnelArgv,
} from "./ssh";
import { HostStore, type SavedHost } from "./store";

/** The shell's id for the host this desktop embeds; saved hosts use their base32 `hostId`. */
export const LOCAL_HOST_ID = "local";

const TUNNEL_RETRY_MS = 2_000;
const TUNNEL_READY_ATTEMPTS = 40;
const UPDATE_RECHECKS = 24;
const UPDATE_RECHECK_MS = 5_000;

export interface LocalHost {
	readonly hostId: string;
	readonly name: string;
	readonly surfaceUrl: string;
	readonly surfaceOrigin: string;
}

export interface HostManagerOptions {
	/** Where `hosts.json` and the 0600 device keys live (the desktop's stable user data). */
	readonly dir: string;
	readonly release: ChannelRelease;
	readonly local: LocalHost;
	readonly homeDir: string;
	readonly deviceName: string;
	/** The route the host's surface last showed, read once per entry point for its surface URL. */
	readonly routeFor?: (hostId: string) => string;
	/** The desktop is the older side of a mismatch: its own update check. */
	readonly updateClient?: () => void;
	readonly onError?: (scope: string, error: unknown) => void;
	readonly ssh?: SshRunner;
	readonly fetch?: typeof fetch;
	readonly openLink?: (options: HostLinkOptions) => HostLink;
	readonly serveEntry?: (link: HostLink) => EntryPoint;
	readonly requestUpdate?: typeof requestHostUpdate;
	readonly freePort?: () => number;
	readonly sleep?: (ms: number) => Promise<void>;
	readonly now?: () => number;
}

interface Tunnel {
	readonly port: number;
	process: SshProcess;
}

interface RunningHost {
	saved: SavedHost;
	readonly identity: DeviceIdentity;
	route: string;
	link?: HostLink;
	entry?: EntryPoint;
	surfaceUrl?: string;
	tunnel?: Tunnel;
	status: ShellHostStatus;
	mismatch?: ShellHostMismatch;
	updating: boolean;
	updateOutcome?: ShellUpdateOutcome;
	closed: boolean;
}

interface Adding extends ShellAdding {
	readonly abort: AbortController;
}

function mismatchOf(host: ChannelRelease | null, client: ChannelRelease): ShellHostMismatch {
	return { host, client, update: host === null || olderRelease(host, client) ? "host" : "client" };
}

function freeLoopbackPort(): number {
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = server.port ?? 0;
	server.stop(true);
	return port;
}

interface HostLinkTarget {
	readonly kind: "claimUrl" | "joinUrl";
	/** The id of the host whose key the link names. */
	readonly hostId: string;
}

function linkTarget(link: string): HostLinkTarget | null {
	try {
		const { pathname, hash } = new URL(link);
		const kind = pathname === CLAIM_PATH ? "claimUrl" : pathname === JOIN_PATH ? "joinUrl" : null;
		const fingerprint = new URLSearchParams(hash.slice(1)).get(ACCESS_LINK_FINGERPRINT_KEY);
		const digest = fingerprint ? base64UrlToBytes(fingerprint) : null;
		return kind && digest ? { kind, hostId: hostIdOfDigest(digest) } : null;
	} catch {
		return null;
	}
}

function addError(error: unknown): { error: ShellAddError; detail?: string } {
	if (error instanceof SshBootstrapError) return { error: error.code, detail: error.message };
	if (error instanceof PairingError) {
		switch (error.code) {
			case "invalid-link":
				return { error: "invalid-link" };
			case "identity_mismatch":
				return { error: "wrong-host" };
			case "unreachable":
				return { error: "unreachable" };
			case "denied":
			case "expired":
				return { error: error.code };
			default:
				return { error: "refused", detail: error.code };
		}
	}
	return { error: "failed", detail: error instanceof Error ? error.message : String(error) };
}

/** The desktop's hosts: the local one and every paired one with its own link and entry point (see the SPEC). */
export class HostManager {
	readonly #options: HostManagerOptions;
	readonly #store: HostStore;
	readonly #hosts = new Map<string, RunningHost>();
	readonly #listeners = new Set<(state: ShellState) => void>();
	#active: string = LOCAL_HOST_ID;
	#adding: Adding | undefined;
	#started = false;

	constructor(options: HostManagerOptions) {
		this.#options = options;
		this.#store = new HostStore(options.dir);
	}

	get #fetch(): typeof fetch {
		return this.#options.fetch ?? fetch;
	}

	get #ssh(): SshRunner {
		return this.#options.ssh ?? systemSshRunner;
	}

	#sleep(ms: number): Promise<void> {
		return this.#options.sleep ? this.#options.sleep(ms) : Bun.sleep(ms);
	}

	/** Opens every saved host whose device key loads; one that does not is reported and skipped. */
	async start(): Promise<void> {
		if (this.#started) return;
		this.#started = true;
		for (const saved of this.#store.hosts()) {
			const stored = this.#store.key(saved.hostId);
			if (!stored) continue;
			try {
				const identity = await loadDeviceIdentity(stored);
				this.#open(saved, identity);
			} catch (error) {
				this.#options.onError?.("host_key", error);
			}
		}
		this.#emit();
	}

	state(): ShellState {
		const { local } = this.#options;
		const hosts: ShellHost[] = [
			{
				hostId: LOCAL_HOST_ID,
				name: local.name,
				kind: "local",
				status: "connected",
				address: local.surfaceOrigin,
				surfaceUrl: local.surfaceUrl,
				surfaceOrigin: local.surfaceOrigin,
			},
		];
		for (const running of this.#hosts.values()) hosts.push(this.#shellHost(running));
		const adding = this.#adding
			? {
					kind: this.#adding.kind,
					step: this.#adding.step,
					...(this.#adding.code ? { code: this.#adding.code } : {}),
				}
			: undefined;
		return { hosts, activeHostId: this.#active, ...(adding ? { adding } : {}) };
	}

	#shellHost(running: RunningHost): ShellHost {
		const { saved, entry, surfaceUrl } = running;
		return {
			hostId: saved.hostId,
			name: saved.name,
			kind: saved.kind,
			status: running.status,
			address: saved.ssh ? `ssh ${saved.ssh.alias}` : saved.route,
			...(entry && surfaceUrl ? { surfaceUrl, surfaceOrigin: entry.origin } : {}),
			...(running.mismatch ? { mismatch: running.mismatch } : {}),
			...(running.updating ? { updating: true } : {}),
			...(running.updateOutcome ? { updateOutcome: running.updateOutcome } : {}),
		};
	}

	subscribe(listener: (state: ShellState) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#emit(): void {
		const state = this.state();
		for (const listener of this.#listeners) listener(state);
	}

	get activeHostId(): string {
		return this.#active;
	}

	select(hostId: string): void {
		if (hostId !== LOCAL_HOST_ID && !this.#hosts.has(hostId)) return;
		if (this.#active === hostId) return;
		this.#active = hostId;
		this.#emit();
	}

	/** The host whose surface runs at `origin`, the only origin its view is accepted from. */
	hostForOrigin(origin: string): string | undefined {
		if (origin === this.#options.local.surfaceOrigin) return LOCAL_HOST_ID;
		for (const [hostId, running] of this.#hosts) {
			if (running.entry?.origin === origin) return hostId;
		}
		return undefined;
	}

	sshHosts(): string[] {
		return sshConfigHosts(this.#options.homeDir);
	}

	#open(saved: SavedHost, identity: DeviceIdentity, tunnel?: Tunnel): RunningHost {
		const running: RunningHost = {
			saved,
			identity,
			route: saved.route,
			status: "connecting",
			updating: false,
			closed: false,
		};
		this.#hosts.set(saved.hostId, running);
		if (saved.ssh) {
			running.tunnel =
				tunnel ?? this.#spawnTunnel(saved.ssh.alias, this.#freePort(), saved.ssh.remotePort);
			running.route = `http://127.0.0.1:${running.tunnel.port}`;
			this.#keepTunnel(running);
		}
		this.#connect(running);
		return running;
	}

	#freePort(): number {
		return (this.#options.freePort ?? freeLoopbackPort)();
	}

	#spawnTunnel(alias: string, port: number, remotePort: number): Tunnel {
		return { port, process: this.#ssh.spawn(tunnelArgv(alias, port, remotePort)) };
	}

	#keepTunnel(running: RunningHost): void {
		const tunnel = running.tunnel;
		const ssh = running.saved.ssh;
		if (!tunnel || !ssh) return;
		void tunnel.process.exited.then(async () => {
			if (running.closed || running.tunnel !== tunnel) return;
			await this.#sleep(TUNNEL_RETRY_MS);
			if (running.closed || running.tunnel !== tunnel) return;
			tunnel.process = this.#ssh.spawn(tunnelArgv(ssh.alias, tunnel.port, ssh.remotePort));
			this.#keepTunnel(running);
		});
	}

	#connect(running: RunningHost): void {
		const link = (this.#options.openLink ?? openHostLink)({
			route: running.route,
			pins: running.saved.pins,
			deviceKeys: running.identity.channelKeys,
			release: this.#options.release,
		});
		running.link = link;
		running.entry = (this.#options.serveEntry ?? serveEntryPoint)(link);
		link.onState((state) => {
			if (running.link === link) this.#onLinkState(running, state);
		});
		this.#onLinkState(running, link.state);
	}

	#disconnect(running: RunningHost): void {
		running.link?.close();
		running.entry?.stop();
		delete running.link;
		delete running.entry;
		delete running.surfaceUrl;
	}

	#onLinkState(running: RunningHost, state: HostLinkState): void {
		const before = running.status;
		switch (state.kind) {
			case "connecting":
				if (running.status !== "unreachable") running.status = "connecting";
				break;
			case "open":
				running.status = "connected";
				if (running.entry) {
					running.surfaceUrl ??= `${running.entry.url}${this.#options.routeFor?.(running.saved.hostId) ?? ""}`;
				}
				delete running.mismatch;
				delete running.updateOutcome;
				break;
			case "waiting":
				running.status = "unreachable";
				break;
			case "stopped":
				if (state.stop.code === "refused") running.status = "revoked";
				else if (state.stop.code === "identity_mismatch") running.status = "identity-changed";
				else if (state.stop.code === "version_mismatch") {
					const old = running.mismatch?.host?.version;
					running.status = "needs-update";
					running.mismatch = mismatchOf(state.stop.host, state.stop.client);
					if (running.mismatch.host?.version !== old) delete running.updateOutcome;
				}
				if (state.stop.code !== "closed" && !this.#needsHostUpdate(running)) {
					delete running.updateOutcome;
				}
				break;
		}
		if (running.status !== before || state.kind === "stopped") this.#emit();
	}

	/** The tunnel ends on this computer, and what goes through it signs in as the owner. */
	readonly #tunnelFetch = ((input: Parameters<typeof fetch>[0], init?: BunFetchRequestInit) =>
		this.#fetch(input, { ...init, proxy: false })) as typeof fetch;

	async #whoami(origin: string, init: BunFetchRequestInit): Promise<AccessWhoami> {
		const response = await this.#fetch(`${origin}${ACCESS_ROUTE}whoami`, init);
		if (!response.ok) throw new PairingError("unreachable");
		return (await response.json()) as AccessWhoami;
	}

	#known(hostId: string): boolean {
		return hostId === this.#options.local.hostId || this.#hosts.has(hostId);
	}

	#begin(kind: "link" | "ssh", step: ShellAdding["step"]): Adding | null {
		if (this.#adding) return null;
		this.#adding = { kind, step, abort: new AbortController() };
		this.#emit();
		return this.#adding;
	}

	#step(adding: Adding, step: ShellAdding["step"], code?: string): void {
		if (this.#adding?.abort !== adding.abort) return;
		this.#adding = { kind: adding.kind, step, abort: adding.abort, ...(code ? { code } : {}) };
		this.#emit();
	}

	#end(adding: Adding): void {
		if (this.#adding?.abort !== adding.abort) return;
		this.#adding = undefined;
		this.#emit();
	}

	cancelAdd(): void {
		this.#adding?.abort.abort(new Error("cancelled"));
	}

	#save(paired: PairedHost, identity: DeviceIdentity, extra: Partial<SavedHost>, tunnel?: Tunnel) {
		const saved: SavedHost = {
			hostId: paired.hostId,
			name: paired.hostName,
			fingerprint: paired.fingerprint,
			kind: extra.kind ?? "link",
			route: paired.origin,
			...(extra.ssh ? { ssh: extra.ssh } : {}),
			pins: paired.pins,
			addedAt: (this.#options.now ?? Date.now)(),
		};
		this.#store.save(saved, identity.stored);
		this.#open(saved, identity, tunnel);
		if (!this.#adding?.abort.signal.aborted) this.#active = saved.hostId;
	}

	/** Pairs with a host by a claim or join link the person pasted; the link names the host key it pins. */
	async addByLink(input: ShellLinkInput): Promise<ShellAddResult> {
		const link = input.link.trim();
		const target = linkTarget(link);
		if (!target) return { ok: false, error: "invalid-link" };
		if (this.#known(target.hostId)) return { ok: false, error: "already-added" };
		const adding = this.#begin("link", "pairing");
		if (!adding) return { ok: false, error: "busy" };
		try {
			const identity = await newDeviceIdentity();
			const paired = await pairDevice({
				...(target.kind === "claimUrl" ? { claimUrl: link } : { joinUrl: link }),
				deviceKey: identity.deviceKey,
				names: {
					deviceName: input.deviceName,
					...(input.personName ? { personName: input.personName } : {}),
				},
				onPending: ({ code }) => this.#step(adding, "pending", code),
				fetch: this.#fetch,
				signal: adding.abort.signal,
			});
			if (target.kind === "joinUrl") adding.abort.signal.throwIfAborted();
			this.#save(paired, identity, { kind: "link" });
			return { ok: true, hostId: paired.hostId };
		} catch (error) {
			return { ok: false, ...addError(error) };
		} finally {
			this.#end(adding);
		}
	}

	async #tunnelReady(
		tunnel: Tunnel,
		origin: string,
		init: BunFetchRequestInit & { signal: AbortSignal },
	): Promise<AccessWhoami> {
		let exited = false;
		void tunnel.process.exited.then(() => {
			exited = true;
		});
		for (let attempt = 0; attempt < TUNNEL_READY_ATTEMPTS; attempt += 1) {
			if (exited) throw new SshBootstrapError("ssh-failed", "the SSH tunnel closed");
			try {
				return await this.#whoami(origin, init);
			} catch (error) {
				if (init.signal.aborted) throw error;
				await this.#sleep(250);
			}
		}
		throw new SshBootstrapError("ssh-failed", "the host never answered through the SSH tunnel");
	}

	/**
	 * Pairs with an SSH server's host as its owner, starting one only when the server has none. Its route is
	 * an `ssh -L` tunnel to its loopback, or its public address when it has a certificate (see the SPEC).
	 */
	async addBySsh(alias: string, options: ShellSshOptions = {}): Promise<ShellAddResult> {
		if (!this.sshHosts().includes(alias)) return { ok: false, error: "ssh-failed" };
		const adding = this.#begin("ssh", "connecting");
		if (!adding) return { ok: false, error: "busy" };
		let tunnel: Tunnel | undefined;
		let undo: BootstrappedHost["undo"];
		let saved = false;
		let kept = false;
		try {
			const remote = await bootstrapOverSsh({
				runner: this.#ssh,
				alias,
				release: this.#options.release,
				update: options.update === true,
				signal: adding.abort.signal,
				onStep: (step) => this.#step(adding, step),
				sleep: (ms) => this.#sleep(ms),
			});
			undo = remote.undo;
			this.#step(adding, "pairing");
			tunnel = this.#spawnTunnel(alias, this.#freePort(), remote.port);
			const origin = `${remote.protocol}//127.0.0.1:${tunnel.port}`;
			const init = {
				proxy: false as const,
				signal: adding.abort.signal,
				...(remote.serverName ? { tls: { serverName: remote.serverName } } : {}),
			};
			const who = await this.#tunnelReady(tunnel, origin, init);
			if (this.#known(who.hostId)) return { ok: false, error: "already-added" };
			const minted = await this.#fetch(`${origin}${ACCESS_ROUTE}owner-link`, {
				...init,
				method: "POST",
				headers: {
					Authorization: `Bearer ${remote.ownerToken}`,
					"Content-Type": "application/json",
					[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
				},
				body: "{}",
			});
			if (!minted.ok) throw new PairingError("unreachable", `owner link: ${minted.status}`);
			const ownerLink = (await minted.json()) as AccessOwnerLink;
			const fragment = new URLSearchParams({
				[ACCESS_LINK_TOKEN_KEY]: ownerLink.token,
				[ACCESS_LINK_FINGERPRINT_KEY]: ownerLink.linkFingerprint,
			});
			const publicOrigin = remote.serverName ? who.publicUrls[0] : undefined;
			const url = `${publicOrigin ?? origin}${ownerLink.kind === "claim" ? CLAIM_PATH : JOIN_PATH}#${fragment}`;
			const identity = await newDeviceIdentity();
			const paired = await pairDevice({
				...(ownerLink.kind === "claim" ? { claimUrl: url } : { joinUrl: url }),
				deviceKey: identity.deviceKey,
				names: { personName: userInfo().username || alias, deviceName: this.#options.deviceName },
				fetch: publicOrigin ? this.#fetch : this.#tunnelFetch,
				signal: adding.abort.signal,
				claimIsRepeatable: true,
			});
			adding.abort.signal.throwIfAborted();
			saved = true;
			if (publicOrigin) this.#save(paired, identity, { kind: "link" });
			else {
				const ssh = { alias, remotePort: remote.port };
				this.#save(paired, identity, { kind: "ssh", ssh }, tunnel);
				kept = true;
			}
			return {
				ok: true,
				hostId: paired.hostId,
				...(remote.keepRunning ? { keepRunning: remote.keepRunning } : {}),
			};
		} catch (error) {
			return { ok: false, ...addError(error) };
		} finally {
			if (!kept) tunnel?.process.kill();
			if (adding.abort.signal.aborted && !saved) await undo?.();
			this.#end(adding);
		}
	}

	remove(hostId: string): void {
		const running = this.#hosts.get(hostId);
		if (!running) return;
		running.closed = true;
		this.#disconnect(running);
		running.tunnel?.process.kill();
		this.#hosts.delete(hostId);
		this.#store.remove(hostId);
		if (this.#active === hostId) this.#active = LOCAL_HOST_ID;
		this.#emit();
	}

	/** The update action of a `needs-update` host: the host's own `host.update`, or this desktop's update check. */
	async update(hostId: string): Promise<void> {
		const running = this.#hosts.get(hostId);
		if (!running?.mismatch || running.updating) return;
		if (running.mismatch.update === "client") {
			this.#options.updateClient?.();
			return;
		}
		const installed =
			running.updateOutcome === "restart" || running.updateOutcome === "restart-port";
		running.updating = true;
		if (!installed) delete running.updateOutcome;
		this.#emit();
		try {
			if (installed) await this.#reconnect(running);
			else {
				const outcome = await this.#updateHost(running);
				if (outcome) running.updateOutcome = outcome;
			}
		} finally {
			running.updating = false;
			this.#emit();
		}
	}

	#needsHostUpdate(running: RunningHost): boolean {
		return running.status === "needs-update" && running.mismatch?.update === "host";
	}

	/** Dials the host anew and waits for its answer, which sets the status and the mismatch. */
	#reconnect(running: RunningHost): Promise<ShellHostStatus> {
		this.#disconnect(running);
		this.#connect(running);
		return this.#settled(running);
	}

	/** Has the host install and restart; why that did not end with a host of this release, or nothing to say. */
	async #updateHost(running: RunningHost): Promise<ShellUpdateOutcome | undefined> {
		try {
			const answer = await (this.#options.requestUpdate ?? requestHostUpdate)({
				route: running.route,
				pins: running.saved.pins,
				deviceKeys: running.identity.channelKeys,
				release: this.#options.release,
			});
			if (answer?.ok === false) return answer.error;
			if (answer?.restart === "manual") return "restart";
			if (answer?.restart === "port") return "restart-port";
		} catch (error) {
			this.#options.onError?.("host_update", error);
		}
		for (let attempt = 0; attempt < UPDATE_RECHECKS; attempt += 1) {
			await this.#sleep(UPDATE_RECHECK_MS);
			if (running.closed) return undefined;
			await (this.#needsHostUpdate(running) ? this.#reconnect(running) : this.#settled(running));
			if (running.status !== "unreachable" && !this.#needsHostUpdate(running)) return undefined;
		}
		return this.#needsHostUpdate(running) ? "failed" : undefined;
	}

	#settled(running: RunningHost): Promise<ShellHostStatus> {
		const link = running.link;
		return new Promise((resolve) => {
			if (!link) {
				resolve(running.status);
				return;
			}
			const check = (state: HostLinkState) => {
				if (state.kind === "open" || state.kind === "stopped" || state.kind === "waiting") {
					stop();
					resolve(running.status);
				}
			};
			const stop = link.onState(check);
			check(link.state);
		});
	}

	stop(): void {
		for (const running of this.#hosts.values()) {
			running.closed = true;
			this.#disconnect(running);
			running.tunnel?.process.kill();
		}
		this.#hosts.clear();
		this.#listeners.clear();
	}
}
