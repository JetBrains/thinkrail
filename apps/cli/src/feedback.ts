import { type BuildKind, sendAgentFeedback } from "@thinkrail/server";
import { channel, posthogProjectKey, version } from "@thinkrail/shared/version";

export const FEEDBACK_USAGE = `Usage: thinkrail feedback <message>
       thinkrail feedback < message.txt

Send feedback about ThinkRail to its team. It carries your message, a random installation ID,
the app version, release channel and build type, and your OS and CPU type.
Please don't include secrets, code, or personal data.`;

export function feedbackCommand(
	build: BuildKind,
	execPath: string,
	apiKey: string,
): string | undefined {
	if (build !== "binary" || !apiKey) return undefined;
	return `'${execPath.replaceAll("'", `'\\''`)}' feedback`;
}

export interface FeedbackIo {
	send: (message: string) => Promise<void>;
	readStdin: () => Promise<string>;
	isTty: boolean;
}

const defaultIo = (build: BuildKind): FeedbackIo => ({
	send: (message) =>
		sendAgentFeedback({
			message,
			posthogApiKey: posthogProjectKey,
			appVersion: version,
			channel,
			build,
		}),
	readStdin: () => Bun.stdin.text(),
	isTty: process.stdin.isTTY === true,
});

export async function runFeedback(
	argv: readonly string[],
	build: BuildKind,
	io: FeedbackIo = defaultIo(build),
): Promise<number> {
	const [first] = argv;
	if (first === "-h" || first === "--help") {
		console.log(FEEDBACK_USAGE);
		return 0;
	}
	if (first?.startsWith("-") || (first === undefined && io.isTty)) {
		console.error(FEEDBACK_USAGE);
		return 1;
	}
	try {
		await io.send(first === undefined ? await io.readStdin() : argv.join(" "));
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		return 1;
	}
	console.log("Feedback sent. Thank you!");
	return 0;
}
