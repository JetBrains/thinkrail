import type { AccessSignedIn, AccessWhoami } from "@thinkrail/contracts";
import { AccessRequestError, fetchChallenge, postAccess } from "./api";
import { storedDeviceKey } from "./deviceKey";
import { sessionRequest } from "./proofs";

/** Signs this browser in with the key it holds for the host; false when it holds none or the host forgot it. */
export async function signInWithStoredKey(who: AccessWhoami): Promise<boolean> {
	const key = await storedDeviceKey(who.hostId);
	if (!key) return false;
	try {
		const { challenge } = await fetchChallenge();
		await postAccess<AccessSignedIn>(
			"session",
			await sessionRequest(key, who.hostPublicKey, challenge),
		);
		return true;
	} catch (error) {
		const transient =
			error instanceof AccessRequestError &&
			(error.code === "unreachable" || error.code === "rate-limited");
		if (transient) throw error;
		return false;
	}
}
