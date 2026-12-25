import type { ChannelRelease } from "./channel";

/** The protocol every message between the desktop's trusted shell and a host's surface names. */
export const HOST_SHELL_PROTOCOL = "thinkrail/host-shell/v1";

export type ShellHostKind = "local" | "link" | "ssh";

export type ShellHostStatus =
	| "connecting"
	| "connected"
	| "unreachable"
	| "needs-update"
	| "revoked"
	| "identity-changed";

/** Why the releases of a `needs-update` host differ, and which side the update action updates. */
export interface ShellHostMismatch {
	host: ChannelRelease | null;
	client: ChannelRelease;
	update: "host" | "client";
}

/**
 * `unavailable`: the host has no release to install by itself, or this person may not ask. `restart`: installed,
 * and a person there must start it. `restart-port`: the same, and it needs its port below 1024 back first.
 */
export type ShellUpdateOutcome = "failed" | "unavailable" | "restart" | "restart-port";

/** One host as the shell lists it: the local host first, then the saved ones. */
export interface ShellHost {
	hostId: string;
	name: string;
	kind: ShellHostKind;
	status: ShellHostStatus;
	/** What the person reached the host at: its origin, or `ssh <alias>`. */
	address: string;
	/** The page the host's surface opens (with its one-use credential) from its first connection on, while it has an entry point. */
	surfaceUrl?: string;
	/** The surface's origin: the only one its messages are accepted from. */
	surfaceOrigin?: string;
	mismatch?: ShellHostMismatch;
	/** The update action is running: the host's update, or a new connection to one that already installed it. */
	updating?: boolean;
	/** Why the last update attempt did not end with a host of this release. */
	updateOutcome?: ShellUpdateOutcome;
}

export type ShellAddStep = "connecting" | "installing" | "starting" | "pairing" | "pending";

export type ShellAddError =
	| "invalid-link"
	| "wrong-host"
	| "unreachable"
	| "denied"
	| "expired"
	| "already-added"
	| "busy"
	| "refused"
	| "ssh-failed"
	| "install-failed"
	| "update-needed"
	| "failed";

/** An Add server attempt in progress; `code` is the six digits to compare while the owner approves. */
export interface ShellAdding {
	kind: "link" | "ssh";
	step: ShellAddStep;
	code?: string;
}

export interface ShellState {
	hosts: ShellHost[];
	activeHostId: string;
	adding?: ShellAdding;
}

export type ShellAddResult =
	| {
			ok: true;
			hostId: string;
			/** The host was added, but stops when its user logs out until this command runs on the server. */
			keepRunning?: string;
	  }
	| { ok: false; error: ShellAddError; detail?: string };

export interface ShellLinkInput {
	link: string;
	personName?: string;
	deviceName: string;
}

export interface ShellSshOptions {
	/** The person agreed to replace the older ThinkRail installed on the server (`update-needed`). */
	update?: boolean;
}

/** `__THINKRAIL_NATIVE_HOST_SHELL__`: the desktop's host list and actions, installed in the shell page only. */
export interface NativeHostShellBridge {
	getState(): Promise<ShellState>;
	subscribe(listener: (state: ShellState) => void): () => void;
	select(hostId: string): Promise<void>;
	addByLink(input: ShellLinkInput): Promise<ShellAddResult>;
	/** The `Host` aliases of `~/.ssh/config`, without patterns. */
	sshHosts(): Promise<string[]>;
	addBySsh(alias: string, options?: ShellSshOptions): Promise<ShellAddResult>;
	cancelAdd(): Promise<void>;
	update(hostId: string): Promise<void>;
	remove(hostId: string): Promise<void>;
	/** The preload a host's surface runs; `null` when the host has no surface. */
	surfacePreload(hostId: string): Promise<string | null>;
	/** The host whose surface the person sees, or null while a dialog or a status card stands in its place. */
	surfaceShown(hostId: string | null): void;
}

/** `__THINKRAIL_NATIVE_SURFACE__`: how a host's surface talks to the shell that shows it. */
export interface NativeSurfaceBridge {
	readonly shellOrigin: string;
	post(envelope: SurfaceEnvelope): void;
	/** `senderOrigin` is the origin the message came from, as the transport attributes it. */
	subscribe(listener: (data: unknown, senderOrigin: string) => void): () => void;
}

/** A project's or workspace's marker: an agent runs there, or something waits for the person. */
export type SurfaceAttention = "none" | "running" | "attention";

export interface SurfaceWorkspaceOverview {
	id: string;
	name: string;
	attention: SurfaceAttention;
}

export interface SurfaceProjectOverview {
	id: string;
	name: string;
	attention: SurfaceAttention;
	workspaces: SurfaceWorkspaceOverview[];
}

/** What a surface tells the shell about its host: enough for the tree and attention, nothing else. */
export interface SurfaceOverview {
	connection: "connected" | "connecting" | "disconnected";
	projects: SurfaceProjectOverview[];
	activeProjectId?: string;
	activeWorkspaceId?: string;
}

export type SurfaceMessage =
	| { type: "overview"; overview: SurfaceOverview }
	| { type: "route"; route: string }
	| { type: "add-server" };

/** `hosts`: whether the shell shows its Hosts column, and whether this surface may open its Add server dialog. */
export type ShellMessage =
	| { type: "navigate"; route: string }
	| { type: "hosts"; column: boolean; addServer: boolean };

export interface SurfaceEnvelope {
	protocol: typeof HOST_SHELL_PROTOCOL;
	/** The surface's own origin. */
	from: string;
	message: SurfaceMessage;
}

export interface ShellEnvelope {
	protocol: typeof HOST_SHELL_PROTOCOL;
	/** The origin of the one surface the message is for. */
	to: string;
	message: ShellMessage;
}

export const SURFACE_OVERVIEW_LIMITS = {
	projects: 500,
	workspaces: 500,
	name: 256,
	id: 256,
	route: 2048,
} as const;

const ATTENTION: readonly SurfaceAttention[] = ["none", "running", "attention"];
const CONNECTION: readonly SurfaceOverview["connection"][] = [
	"connected",
	"connecting",
	"disconnected",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const boundedString = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max;

function route(value: unknown): string | null {
	return boundedString(value, SURFACE_OVERVIEW_LIMITS.route) && value.startsWith("#/v1")
		? value
		: null;
}

function attention(value: unknown): SurfaceAttention | null {
	return ATTENTION.includes(value as SurfaceAttention) ? (value as SurfaceAttention) : null;
}

function workspaceOverview(value: unknown): SurfaceWorkspaceOverview | null {
	if (!isRecord(value)) return null;
	const mark = attention(value.attention);
	if (
		!boundedString(value.id, SURFACE_OVERVIEW_LIMITS.id) ||
		!boundedString(value.name, SURFACE_OVERVIEW_LIMITS.name) ||
		mark === null
	) {
		return null;
	}
	return { id: value.id, name: value.name, attention: mark };
}

function projectOverview(value: unknown): SurfaceProjectOverview | null {
	if (!isRecord(value) || !Array.isArray(value.workspaces)) return null;
	const mark = attention(value.attention);
	if (
		!boundedString(value.id, SURFACE_OVERVIEW_LIMITS.id) ||
		!boundedString(value.name, SURFACE_OVERVIEW_LIMITS.name) ||
		mark === null ||
		value.workspaces.length > SURFACE_OVERVIEW_LIMITS.workspaces
	) {
		return null;
	}
	const workspaces: SurfaceWorkspaceOverview[] = [];
	for (const entry of value.workspaces) {
		const workspace = workspaceOverview(entry);
		if (!workspace) return null;
		workspaces.push(workspace);
	}
	return { id: value.id, name: value.name, attention: mark, workspaces };
}

function overview(value: unknown): SurfaceOverview | null {
	if (!isRecord(value) || !Array.isArray(value.projects)) return null;
	const connection = CONNECTION.includes(value.connection as SurfaceOverview["connection"])
		? (value.connection as SurfaceOverview["connection"])
		: null;
	if (connection === null || value.projects.length > SURFACE_OVERVIEW_LIMITS.projects) return null;
	const projects: SurfaceProjectOverview[] = [];
	for (const entry of value.projects) {
		const project = projectOverview(entry);
		if (!project) return null;
		projects.push(project);
	}
	const active = (key: "activeProjectId" | "activeWorkspaceId") =>
		boundedString(value[key], SURFACE_OVERVIEW_LIMITS.id) ? { [key]: value[key] } : {};
	return {
		connection,
		projects,
		...active("activeProjectId"),
		...active("activeWorkspaceId"),
	};
}

function surfaceMessage(value: unknown): SurfaceMessage | null {
	if (!isRecord(value)) return null;
	if (value.type === "overview") {
		const parsed = overview(value.overview);
		return parsed && { type: "overview", overview: parsed };
	}
	if (value.type === "route") {
		const parsed = route(value.route);
		return parsed === null ? null : { type: "route", route: parsed };
	}
	return value.type === "add-server" ? { type: "add-server" } : null;
}

function shellMessage(value: unknown): ShellMessage | null {
	if (!isRecord(value)) return null;
	if (value.type === "hosts") {
		const { column, addServer } = value;
		return typeof column === "boolean" && typeof addServer === "boolean"
			? { type: "hosts", column, addServer }
			: null;
	}
	if (value.type !== "navigate") return null;
	const parsed = route(value.route);
	return parsed === null ? null : { type: "navigate", route: parsed };
}

export function surfaceEnvelope(from: string, message: SurfaceMessage): SurfaceEnvelope {
	return { protocol: HOST_SHELL_PROTOCOL, from, message };
}

export function shellEnvelope(to: string, message: ShellMessage): ShellEnvelope {
	return { protocol: HOST_SHELL_PROTOCOL, to, message };
}

/** The shell's side: a surface message only from `expectedOrigin` (as the transport attributes it) and naming it. */
export function readSurfaceEnvelope(
	data: unknown,
	senderOrigin: string,
	expectedOrigin: string,
): SurfaceMessage | null {
	if (senderOrigin !== expectedOrigin || !isRecord(data)) return null;
	if (data.protocol !== HOST_SHELL_PROTOCOL || data.from !== expectedOrigin) return null;
	return surfaceMessage(data.message);
}

/** The surface's side: a shell message, or null unless it came from the shell and is addressed to `selfOrigin`. */
export function readShellEnvelope(
	data: unknown,
	senderOrigin: string,
	shellOrigin: string,
	selfOrigin: string,
): ShellMessage | null {
	if (senderOrigin !== shellOrigin || !isRecord(data)) return null;
	if (data.protocol !== HOST_SHELL_PROTOCOL || data.to !== selfOrigin) return null;
	return shellMessage(data.message);
}
