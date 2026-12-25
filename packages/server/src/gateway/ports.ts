import { join } from "node:path";
import { CodedError } from "@thinkrail/shared/codedError";
import { writeSecretFile } from "@thinkrail/shared/secretFile";
import { isObject, readStateFile, stateUnreadable } from "./stateFile";

const PORTS_FILE = "host-ports.json";

/** The ports the gateway hands out, one per person, for their host's origin. */
export interface PortRange {
	readonly first: number;
	readonly last: number;
}

interface StoredPorts {
	readonly ports: ReadonlyMap<string, number>;
	readonly retired: ReadonlySet<number>;
}

const isPort = (value: unknown): value is number =>
	Number.isInteger(value) && Number(value) > 0 && Number(value) <= 65_535;

function readPorts(path: string): StoredPorts {
	const stored = readStateFile(path);
	if (stored === null) return { ports: new Map(), retired: new Set() };
	const { people, retired = [] } = stored;
	if (!isObject(people) || !Array.isArray(retired) || !retired.every(isPort)) {
		return stateUnreadable(path);
	}
	const ports = new Map<string, number>();
	const given = new Set<number>();
	for (const [personId, port] of Object.entries(people)) {
		if (!isPort(port) || given.has(port)) return stateUnreadable(path);
		given.add(port);
		ports.set(personId, port);
	}
	return { ports, retired: new Set(retired) };
}

function writePorts(path: string, { ports, retired }: StoredPorts): void {
	const kept = { version: 1, people: Object.fromEntries(ports), retired: [...retired] };
	writeSecretFile(path, `${JSON.stringify(kept, null, "\t")}\n`);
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
	/** The gateway's own listeners. */
	readonly #reserved: () => readonly number[];
	/** Handed out under an earlier range: nobody's now, and never given again. */
	readonly #retired: ReadonlySet<number>;
	/** Whether this range retires a port the file still names as someone's. */
	readonly #narrowed: boolean;
	#ports: ReadonlyMap<string, number>;

	constructor(dir: string, range: PortRange, reserved: () => readonly number[]) {
		this.#path = join(dir, PORTS_FILE);
		this.#range = range;
		this.#reserved = reserved;
		const stored = readPorts(this.#path);
		const inRange = ([, port]: [string, number]) => port >= range.first && port <= range.last;
		const ports = new Map([...stored.ports].filter(inRange));
		const outside = [...stored.ports].filter((entry) => !inRange(entry)).map(([, port]) => port);
		this.#ports = ports;
		this.#retired = new Set([...stored.retired, ...outside]);
		this.#narrowed = outside.length > 0;
	}

	/** Makes the retirements final, once the gateway listens: a launch that failed costs nobody their port. */
	commitRetired(): void {
		if (this.#narrowed) writePorts(this.#path, { ports: this.#ports, retired: this.#retired });
	}

	/** The port the person holds, if they were ever given one. */
	heldBy(personId: string): number | undefined {
		return this.#ports.get(personId);
	}

	/** Every port of the range handed out so far, a removed person's included. */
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
		const taken = new Set([...this.#ports.values(), ...this.#retired, ...this.#reserved()]);
		for (let port = this.#range.first; port <= this.#range.last; port += 1) {
			if (taken.has(port) || !listens(listen, port)) continue;
			const ports = new Map([...this.#ports, [personId, port]]);
			writePorts(this.#path, { ports, retired: this.#retired });
			this.#ports = ports;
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
