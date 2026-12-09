import { join } from "node:path";
import { dataDir } from "../persistence";
import { createPeopleState, type PeopleState } from "./flows";

let current: { readonly dir: string; readonly state: PeopleState } | null = null;

/** The access folder of the current data dir. */
export function accessDir(): string {
	return join(dataDir(), "access");
}

/** This process's people state for the current data dir, created on first use. */
export function peopleState(): PeopleState {
	const dir = accessDir();
	if (current?.dir !== dir) current = { dir, state: createPeopleState(dir) };
	return current.state;
}

/** Forgets the in-memory state (sessions, challenges, links): what a host restart does. */
export function resetPeopleState(): void {
	current = null;
}
