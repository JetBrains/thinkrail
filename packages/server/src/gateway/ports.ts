import { join } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";

const PORTS_FILE = "host-ports.json";

/** The ports the gateway hands out, one per person, for their host's origin. */
export interface PortRange {
	readonly first: number;
	readonly last: number;
}

function readPorts(path: string, range: PortRange): Map<string, number> {
	let stored: unknown;
	try {
		stored = JSON.parse(readSecretFile(path) ?? "null");
	} catch {
		stored = null;
	}
	const people =
		typeof stored === "object" && stored !== null
			? (stored as { people?: unknown }).people
			: undefined;
	const ports = new Map<string, number>();
	if (typeof people !== "object" || people === null) return ports;
	const taken = new Set<number>();
	for (const [personId, port] of Object.entries(people)) {
		if (!Number.isInteger(port) || port < range.first || port > range.last) continue;
		if (taken.has(port as number)) continue;
		taken.add(port as number);
		ports.set(personId, port as number);
	}
	return ports;
}

/** False when another program holds the port. */
function listens(listen: (port: number) => void, port: number): boolean {
	try {
		listen(port);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") return false;
		throw error;
	}
}

/** `<dir>/host-ports.json` (0600): each person's port, handed out once and never to anyone else. */
export class HostPorts {
	readonly #path: string;
	readonly #range: PortRange;
	readonly #reserved: ReadonlySet<number>;
	readonly #ports: Map<string, number>;

	constructor(dir: string, range: PortRange, reserved: readonly number[]) {
		this.#path = join(dir, PORTS_FILE);
		this.#range = range;
		this.#reserved = new Set(reserved);
		this.#ports = readPorts(this.#path, range);
	}

	/** The port the person holds, if they were ever given one. */
	heldBy(personId: string): number | undefined {
		return this.#ports.get(personId);
	}

	/** Every port handed out so far, a removed person's included. */
	all(): number[] {
		return [...this.#ports.values()];
	}

	/** The person's port, listened on: the one they hold, or the lowest free one never handed out, kept only once `listen` has it. */
	portOf(personId: string, listen: (port: number) => void): number {
		const held = this.#ports.get(personId);
		if (held !== undefined) {
			listen(held);
			return held;
		}
		const taken = new Set(this.#ports.values());
		for (let port = this.#range.first; port <= this.#range.last; port += 1) {
			if (taken.has(port) || this.#reserved.has(port) || !listens(listen, port)) continue;
			this.#ports.set(personId, port);
			writeSecretFile(
				this.#path,
				`${JSON.stringify({ version: 1, people: Object.fromEntries(this.#ports) }, null, "\t")}\n`,
			);
			return port;
		}
		throw new CodedError(
			"GATEWAY_PORTS_EXHAUSTED",
			"Every port of the gateway's host range is taken.",
		);
	}

	/** Whose host the port is, or undefined for a port the gateway never handed out. */
	personAt(port: number): string | undefined {
		for (const [personId, held] of this.#ports) if (held === port) return personId;
		return undefined;
	}
}
