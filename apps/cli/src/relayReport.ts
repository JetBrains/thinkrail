import { replaceControlCharacters } from "@earendil-works/pi-tui";
import type { AccessRelayLink } from "@thinkrail/contracts";

const UNREACHABLE_AFTER_MS = 5_000;

export interface RelayReportOptions {
	readonly log: (line: string) => void;
	readonly error: (line: string) => void;
	/** The claim link block for this origin, or null once the host has an owner. */
	readonly claimText: (origin: string) => Promise<string | null>;
	/** How long the link may be down before the terminal says so. */
	readonly unreachableAfterMs?: number;
}

const STOPPED_TEXT: Partial<Record<AccessRelayLink["status"], string>> = {
	refused:
		"The relay refused this host: pass a fresh --relay-token (`thinkrail relay-token` on the relay).",
	mismatch: "The relay is not the one its URL names: check the --relay-url.",
	replaced:
		"Another ThinkRail with this data folder took over the relay link. This one takes it back when the other closes; to take it back now, use Settings → People & devices or restart this one.",
};

/** Takes every change of this host's relay link and tells the terminal once per state a person cares about, never once per retry. */
export function relayReporter(options: RelayReportOptions): (link: AccessRelayLink | null) => void {
	let reported: AccessRelayLink["status"] | undefined;
	let announced: string | undefined;
	let down: ReturnType<typeof setTimeout> | undefined;

	const connected = (link: AccessRelayLink): void => {
		const [browserUrl, clientUrl] = [link.browserUrl, link.clientUrl].map((url) =>
			replaceControlCharacters(url ?? ""),
		);
		const addresses = `${browserUrl} ${clientUrl}`;
		if (!browserUrl || (reported === "connected" && announced === addresses)) return;
		reported = "connected";
		if (announced === addresses) {
			options.log("Connected to the relay again.");
			return;
		}
		announced = addresses;
		options.log(`through the relay → ${browserUrl}`);
		if (clientUrl) options.log(`installed clients → ${clientUrl}`);
		void options.claimText(browserUrl).then((text) => {
			if (text) options.log(text);
		});
	};

	return (link) => {
		if (link?.status === "connecting" || link?.status === "retrying") {
			if (reported === "retrying") return;
			down ??= setTimeout(() => {
				down = undefined;
				reported = "retrying";
				options.error(
					`Cannot reach the relay at ${new URL(link.url).host}. Trying again until it answers; check the address, the port and the firewall.`,
				);
			}, options.unreachableAfterMs ?? UNREACHABLE_AFTER_MS);
			return;
		}
		clearTimeout(down);
		down = undefined;
		if (!link) return;
		if (link.status === "connected") {
			connected(link);
			return;
		}
		if (link.status === reported) return;
		reported = link.status;
		const stopped = STOPPED_TEXT[link.status];
		if (stopped) options.error(stopped);
	};
}
