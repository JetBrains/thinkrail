import {
	type DeviceKey,
	type PairedHost,
	PairingError,
	type PairNames,
	pairDevice,
} from "@thinkrail/channel/link";
import { CLAIM_PATH } from "@thinkrail/contracts";

const LINK_NAME_KEY = "name";
const LINK_DEVICE_KEY = "device";

const fragmentOf = (link: string): URLSearchParams =>
	new URLSearchParams(new URL(link).hash.replace(/^#/, ""));
/** The names a link proposes: the person's for an invite naming one, none for another device of a person. */
export function linkNames(
	link: string,
	given: { deviceName?: string | undefined; personName?: string | undefined },
	defaults: { deviceName: string; personName: string },
): PairNames {
	const fragment = fragmentOf(link);
	const claim = new URL(link).pathname === CLAIM_PATH;
	const forPerson = !claim && fragment.get(LINK_DEVICE_KEY) === "1";
	const personName = forPerson
		? undefined
		: (given.personName ?? fragment.get(LINK_NAME_KEY) ?? defaults.personName);
	return {
		deviceName: given.deviceName ?? defaults.deviceName,
		...(personName ? { personName } : {}),
	};
}

export interface PairWithLinkOptions {
	readonly link: string;
	readonly deviceKey: DeviceKey;
	readonly names: PairNames;
	readonly onPending?: (pending: { readonly code: string; readonly expiresAt: number }) => void;
	readonly fetch?: typeof fetch;
	readonly signal?: AbortSignal;
}

/** Why a pairing through a link stopped, in the person's words. */
function pairingMessage(error: PairingError): string {
	switch (error.code) {
		case "invalid-link":
			return "This is not a claim or invite link that names its host's key (…#k=…&fp=…). Ask for a new one.";
		case "identity_mismatch":
			return "The host that answered is not the one the link was made for; nothing was sent to it.";
		default:
			return error.message;
	}
}

/** Claims or joins through `link`; `pairDevice` checks the link's `fp` against the host's key before it posts anything. */
export async function pairWithLink(options: PairWithLinkOptions): Promise<PairedHost> {
	const { link, ...rest } = options;
	const target = new URL(link).pathname === CLAIM_PATH ? { claimUrl: link } : { joinUrl: link };
	try {
		return await pairDevice({ ...rest, ...target });
	} catch (error) {
		throw error instanceof PairingError ? new Error(pairingMessage(error)) : error;
	}
}
