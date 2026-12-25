import { randomBytes } from "node:crypto";
import { renameSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	ACCESS_RESOURCE_KINDS,
	type AccessTailscaleSettings,
	isAccessKey,
	isAccessRole,
	isTailnetNewPeople,
} from "@thinkrail/contracts";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import type { AccessResource, Grant, Role } from "../access";
import { logger } from "../log";

const log = logger("people");

const PEOPLE_FILE = "people.json";
const PEOPLE_VERSION = 1;
const TOUCH_INTERVAL_MS = 60_000;
const OWNER_NAME = "Owner";

export interface StoredDevice {
	readonly id: string;
	readonly name: string;
	/** base64url raw Ed25519 public key. */
	readonly publicKey: string;
	readonly createdAt: number;
	readonly lastSeenAt?: number;
}

export interface StoredPerson {
	readonly id: string;
	readonly name: string;
	readonly createdAt: number;
	readonly grants: readonly Grant[];
	readonly devices: readonly StoredDevice[];
	/** Keys that sign this person in without a device key, each held by one person: `tailscale:<login>`. */
	readonly identities?: readonly string[];
}

interface PeopleFile {
	readonly version: number;
	readonly ownerPersonId?: string;
	readonly people: readonly StoredPerson[];
	readonly tailscale?: AccessTailscaleSettings;
}

const TAILSCALE_DEFAULTS: AccessTailscaleSettings = {
	enabled: false,
	newPeople: "ask",
	serve: false,
};

export interface DeviceOf {
	readonly person: StoredPerson;
	readonly device: StoredDevice;
}

const EMPTY: PeopleFile = { version: PEOPLE_VERSION, people: [] };

const newId = (prefix: string): string => `${prefix}${randomBytes(9).toString("base64url")}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function isGrantTarget(on: unknown): boolean {
	if (on === "host") return true;
	return (
		isRecord(on) &&
		typeof on.id === "string" &&
		ACCESS_RESOURCE_KINDS.some((kind) => kind === on.kind)
	);
}

function isGrant(value: unknown): value is Grant {
	return (
		isRecord(value) &&
		isAccessRole(value.role) &&
		isGrantTarget(value.on) &&
		(value.expiresAt === undefined || typeof value.expiresAt === "number")
	);
}

function isDevice(value: unknown): value is StoredDevice {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		isAccessKey(value.publicKey) &&
		typeof value.createdAt === "number" &&
		(value.lastSeenAt === undefined || typeof value.lastSeenAt === "number")
	);
}

function isPerson(value: unknown): value is StoredPerson {
	return (
		isRecord(value) &&
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		typeof value.createdAt === "number" &&
		Array.isArray(value.grants) &&
		value.grants.every(isGrant) &&
		Array.isArray(value.devices) &&
		value.devices.every(isDevice) &&
		(value.identities === undefined ||
			(Array.isArray(value.identities) &&
				value.identities.every((identity) => typeof identity === "string")))
	);
}

function tailscaleOf(value: unknown): AccessTailscaleSettings {
	if (!isRecord(value)) return TAILSCALE_DEFAULTS;
	return {
		enabled: value.enabled === true,
		newPeople: isTailnetNewPeople(value.newPeople) ? value.newPeople : TAILSCALE_DEFAULTS.newPeople,
		serve: value.serve === true,
	};
}

function isPeopleFile(value: unknown): value is PeopleFile {
	return (
		isRecord(value) &&
		value.version === PEOPLE_VERSION &&
		(value.ownerPersonId === undefined || typeof value.ownerPersonId === "string") &&
		Array.isArray(value.people) &&
		value.people.every(isPerson)
	);
}

interface IdentitiesInput {
	readonly personId: string;
	readonly prefix: string;
	readonly identities: readonly string[];
}

function withIdentities(
	file: PeopleFile,
	{ personId, prefix, identities }: IdentitiesInput,
): PeopleFile {
	if (!file.people.some((person) => person.id === personId)) throw new UnknownPersonError();
	const taken = new Set(identities);
	return {
		...file,
		people: file.people.map((person) => {
			const kept = (person.identities ?? []).filter((identity) =>
				person.id === personId ? !identity.startsWith(prefix) : !taken.has(identity),
			);
			const next = person.id === personId ? [...kept, ...taken] : kept;
			const { identities: _previous, ...rest } = person;
			return next.length > 0 ? { ...rest, identities: next } : rest;
		}),
	};
}

export class UnknownPersonError extends Error {
	constructor() {
		super("No such person on this host.");
		this.name = "UnknownPersonError";
	}
}

export class OwnerPersonError extends Error {
	constructor() {
		super("The host's owner cannot be removed or given another role.");
		this.name = "OwnerPersonError";
	}
}

export class DeviceRegisteredError extends Error {
	constructor() {
		super("This device key is already registered on this host.");
		this.name = "DeviceRegisteredError";
	}
}

const sameTarget = (a: Grant["on"], b: Grant["on"]): boolean =>
	a === "host" || b === "host" ? a === b : a.kind === b.kind && a.id === b.id;

const withGrant = (grants: readonly Grant[], grant: Grant): readonly Grant[] => [
	...grants.filter((held) => !sameTarget(held.on, grant.on)),
	grant,
];

export interface DeviceInput {
	readonly name: string;
	readonly publicKey: string;
}

/** `people.json`: the host's people, their grants and their devices. Writes are atomic and 0600. */
export class PeopleStore {
	readonly #path: string;
	readonly #now: () => number;
	readonly #touched = new Map<string, number>();
	readonly #generations = new Map<string, number>();
	#cache: { signature: string; file: PeopleFile } | null = null;

	constructor(dir: string, now: () => number = Date.now) {
		this.#path = join(dir, PEOPLE_FILE);
		this.#now = now;
	}

	#read(): PeopleFile {
		const stat = statSync(this.#path, { throwIfNoEntry: false });
		if (!stat) {
			this.#cache = null;
			return EMPTY;
		}
		const signature = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
		if (this.#cache?.signature === signature) return this.#cache.file;
		let file: PeopleFile = EMPTY;
		try {
			const parsed: unknown = JSON.parse(readSecretFile(this.#path) ?? "");
			if (isPeopleFile(parsed)) file = parsed;
			else this.#setAside();
		} catch {
			this.#setAside();
		}
		this.#cache = { signature, file };
		return file;
	}

	#setAside(): void {
		try {
			renameSync(this.#path, `${this.#path}.corrupt-${this.#now()}`);
		} catch {}
	}

	#write(file: PeopleFile): void {
		writeSecretFile(this.#path, `${JSON.stringify(file, null, "\t")}\n`);
		const stat = statSync(this.#path);
		this.#cache = { signature: `${stat.mtimeMs}:${stat.size}:${stat.ino}`, file };
	}

	#update(change: (file: PeopleFile) => PeopleFile): void {
		this.#write(change(this.#read()));
	}

	#mapPerson(id: string, change: (person: StoredPerson) => StoredPerson): void {
		const file = this.#read();
		if (!file.people.some((person) => person.id === id)) throw new UnknownPersonError();
		this.#write({
			...file,
			people: file.people.map((person) => (person.id === id ? change(person) : person)),
		});
	}

	/** The person's authentication generation, in memory: a sign-out everywhere, a removal or a role change moves it on; revoking one device does not. */
	generation(personId: string): number {
		return this.#generations.get(personId) ?? 0;
	}

	#revoked(personId: string): void {
		this.#generations.set(personId, this.generation(personId) + 1);
	}

	people(): readonly StoredPerson[] {
		return this.#read().people;
	}

	person(id: string): StoredPerson | undefined {
		return this.people().find((person) => person.id === id);
	}

	ownerPersonId(): string | undefined {
		const file = this.#read();
		return file.people.some((person) => person.id === file.ownerPersonId)
			? file.ownerPersonId
			: undefined;
	}

	hasOwner(): boolean {
		return this.ownerPersonId() !== undefined;
	}

	/** The host's owner person, created as "Owner" with an owner grant on first need. */
	ownerPerson(): StoredPerson {
		const id = this.ownerPersonId();
		const existing = id === undefined ? undefined : this.person(id);
		return existing ?? this.addPerson({ name: OWNER_NAME, role: "owner", owner: true });
	}

	/** Adds a person with one grant, on the host unless `on` names a resource; `owner` makes them the owner person when there is none. */
	addPerson(input: {
		name: string;
		role: Role;
		on?: AccessResource;
		expiresAt?: number;
		owner?: boolean;
		identities?: readonly string[];
		device?: DeviceInput;
	}): StoredPerson {
		if (input.device) this.#refuseRegistered(input.device);
		const grant: Grant = {
			role: input.role,
			on: input.on ?? "host",
			...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
		};
		const person: StoredPerson = {
			id: newId("p_"),
			name: input.name,
			createdAt: this.#now(),
			grants: [grant],
			devices: input.device ? [this.#newDevice(input.device)] : [],
			...(input.identities?.length ? { identities: input.identities } : {}),
		};
		this.#update((file) => ({
			...file,
			...(input.owner && !this.hasOwner() ? { ownerPersonId: person.id } : {}),
			people: [...file.people, person],
		}));
		return person;
	}

	#refuseRegistered({ publicKey }: DeviceInput): void {
		if (this.findDeviceByKey(publicKey)) throw new DeviceRegisteredError();
	}

	#newDevice({ name, publicKey }: DeviceInput): StoredDevice {
		return { id: newId("d_"), name, publicKey, createdAt: this.#now() };
	}

	/** Adds the device and, in the same write, `grant` as `addGrant` does. */
	addDevice(personId: string, input: DeviceInput, grant?: Grant): StoredDevice {
		this.#refuseRegistered(input);
		const device = this.#newDevice(input);
		this.#mapPerson(personId, (person) => ({
			...person,
			...(grant ? { grants: withGrant(person.grants, grant) } : {}),
			devices: [...person.devices, device],
		}));
		if (grant) this.#revoked(personId);
		return device;
	}

	renamePerson(personId: string, name: string): void {
		this.#mapPerson(personId, (person) => ({ ...person, name }));
	}

	renameDevice(deviceId: string, name: string): void {
		const found = this.findDevice(deviceId);
		if (!found) throw new UnknownPersonError();
		this.#mapPerson(found.person.id, (person) => ({
			...person,
			devices: person.devices.map((device) =>
				device.id === deviceId ? { ...device, name } : device,
			),
		}));
	}

	/** Replaces the person's host grant with `role`; their scoped grants are kept. */
	setRole(personId: string, role: Role): void {
		if (personId === this.ownerPersonId()) throw new OwnerPersonError();
		this.#mapPerson(personId, (person) => ({
			...person,
			grants: [{ role, on: "host" }, ...person.grants.filter((grant) => grant.on !== "host")],
		}));
		this.#revoked(personId);
	}

	/** Gives the person `grant`, replacing any grant they hold on the same resource. */
	addGrant(personId: string, grant: Grant): void {
		this.#mapPerson(personId, (person) => ({
			...person,
			grants: withGrant(person.grants, grant),
		}));
		this.#revoked(personId);
	}

	/** Ends the person's grant on `on`, reporting how many grants they still hold; false when they held none there. */
	removeGrant(personId: string, on: AccessResource): number | false {
		const person = this.person(personId);
		if (!person) throw new UnknownPersonError();
		if (!person.grants.some((grant) => sameTarget(grant.on, on))) return false;
		const kept = person.grants.filter((grant) => !sameTarget(grant.on, on));
		this.#mapPerson(personId, (current) => ({ ...current, grants: kept }));
		this.#revoked(personId);
		return kept.length;
	}

	removePerson(personId: string): StoredPerson {
		if (personId === this.ownerPersonId()) throw new OwnerPersonError();
		const person = this.person(personId);
		if (!person) throw new UnknownPersonError();
		this.#update((file) => ({
			...file,
			people: file.people.filter((candidate) => candidate.id !== personId),
		}));
		for (const device of person.devices) this.#touched.delete(device.id);
		this.#revoked(personId);
		return person;
	}

	revokeDevice(deviceId: string): DeviceOf {
		const found = this.findDevice(deviceId);
		if (!found) throw new UnknownPersonError();
		this.#mapPerson(found.person.id, (person) => ({
			...person,
			devices: person.devices.filter((device) => device.id !== deviceId),
		}));
		this.#touched.delete(deviceId);
		return found;
	}

	/** Removes every device of the person and ends all that acts for them, tailnet and gateway keys too. */
	signOutPerson(personId: string): void {
		if (personId === this.ownerPersonId()) throw new OwnerPersonError();
		const person = this.person(personId);
		if (!person) throw new UnknownPersonError();
		this.#mapPerson(personId, (current) => ({ ...current, devices: [] }));
		for (const device of person.devices) this.#touched.delete(device.id);
		this.#revoked(personId);
	}

	findByIdentity(identity: string): StoredPerson | undefined {
		return this.people().find((person) => person.identities?.includes(identity));
	}

	/** Replaces the person's identities that start with `prefix`, taking each new one from whoever held it. */
	setIdentities(personId: string, prefix: string, identities: readonly string[]): void {
		this.#update((file) => withIdentities(file, { personId, prefix, identities }));
	}

	tailscale(): AccessTailscaleSettings {
		return tailscaleOf(this.#read().tailscale);
	}

	/** Saves the settings and, in the same write, `logins` as `setIdentities` does. */
	setTailscale(settings: AccessTailscaleSettings, logins?: IdentitiesInput): void {
		this.#update((file) => ({
			...(logins ? withIdentities(file, logins) : file),
			tailscale: settings,
		}));
	}

	findDevice(deviceId: string): DeviceOf | undefined {
		for (const person of this.people()) {
			const device = person.devices.find((candidate) => candidate.id === deviceId);
			if (device) return { person, device };
		}
		return undefined;
	}

	findDeviceByKey(publicKey: string): DeviceOf | undefined {
		for (const person of this.people()) {
			const device = person.devices.find((candidate) => candidate.publicKey === publicKey);
			if (device) return { person, device };
		}
		return undefined;
	}

	/** Records that the device was seen now, at most one write per device per minute; a failed write is only logged. */
	touch(deviceId: string): void {
		const now = this.#now();
		const last = this.#touched.get(deviceId);
		if (last !== undefined && now - last < TOUCH_INTERVAL_MS) return;
		const found = this.findDevice(deviceId);
		if (!found) return;
		this.#touched.set(deviceId, now);
		try {
			this.#mapPerson(found.person.id, (person) => ({
				...person,
				devices: person.devices.map((device) =>
					device.id === deviceId ? { ...device, lastSeenAt: now } : device,
				),
			}));
		} catch (error) {
			log.warn("could not record when a device was last seen", error);
		}
	}
}
