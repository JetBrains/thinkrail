import { join } from "node:path";
import { dataDir } from "../persistence";
import { createPeopleState, type PeopleState } from "./flows";
import { readOwnerToken } from "./ownerToken";

const accessDir = (): string => join(dataDir(), "access");

let current: { readonly dir: string; readonly state: PeopleState } | null = null;

/** This process's people state for `<dataDir>/access`, created on first use. */
export function peopleState(): PeopleState {
	const dir = accessDir();
	if (current?.dir !== dir) current = { dir, state: createPeopleState(dir) };
	return current.state;
}

/** Forgets the in-memory state (sessions, challenges, links): what a host restart does. */
export function resetPeopleState(): void {
	current = null;
}

/** The owner token of a host on this data dir, for a local command that talks to it; null before any host ran. */
export function storedOwnerToken(): string | null {
	return readOwnerToken(accessDir());
}
