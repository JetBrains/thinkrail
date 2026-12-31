import { SURVEY_OPEN_TEXT_LIMIT } from "@thinkrail/contracts";
import { ensureInstallation } from "../persistence";
import type { BuildKind } from "./events";
import { type AnalyticsEnv, environmentMute } from "./mute";
import { detectOs } from "./service";
import { POSTHOG_EU_HOST } from "./sink";

const REQUEST_TIMEOUT_MS = 10_000;

export interface AgentFeedback {
	message: string;
	posthogApiKey: string;
	appVersion: string;
	channel: string;
	build: BuildKind;
	env?: AnalyticsEnv;
	fetchImpl?: typeof fetch;
}

export async function sendAgentFeedback(feedback: AgentFeedback): Promise<void> {
	const env = feedback.env ?? process.env;
	const message = feedback.message.trim();
	if (!message) throw new Error("Feedback is empty.");
	if (message.length > SURVEY_OPEN_TEXT_LIMIT) {
		throw new Error(
			`Feedback is ${message.length} characters; the limit is ${SURVEY_OPEN_TEXT_LIMIT}.`,
		);
	}
	if (!feedback.posthogApiKey || environmentMute(env)) {
		throw new Error("Feedback is unavailable in source, CI and test runs. Nothing was sent.");
	}
	const host = (env.THINKRAIL_POSTHOG_HOST ?? POSTHOG_EU_HOST).replace(/\/+$/, "");
	const response = await (feedback.fetchImpl ?? fetch)(`${host}/i/v0/e/`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		redirect: "error",
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		body: JSON.stringify({
			api_key: feedback.posthogApiKey,
			event: "agent_feedback_sent",
			distinct_id: ensureInstallation().id,
			properties: {
				message,
				app_version: feedback.appVersion,
				channel: feedback.channel,
				os: detectOs(),
				arch: process.arch,
				build: feedback.build,
				$process_person_profile: false,
				$geoip_disable: true,
			},
		}),
	}).catch(() => null);
	if (!response?.ok) throw new Error("Could not confirm that the feedback was received.");
}
