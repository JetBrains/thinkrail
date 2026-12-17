import { initializeAnalytics, resetAnalyticsForTests, shutdownAnalytics } from "../analytics";
import { runObservation } from "./runAnalytics";

export function recordHostSend(additionalEnabled: boolean) {
	const events: { event: string; properties: Record<string, unknown> }[] = [];
	runObservation.reset();
	initializeAnalytics({
		posthogApiKey: "phc_test",
		additionalEnabled,
		env: {},
		fetchImpl: (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
			events.push(...JSON.parse(String(init?.body)).batch);
			return new Response("{}");
		}) as typeof fetch,
	});
	return async () => {
		await shutdownAnalytics();
		resetAnalyticsForTests();
		runObservation.reset();
		return {
			origins: events
				.filter((e) => e.event.startsWith("agent_run_"))
				.map((e) => e.properties.origin),
			sent: events.filter((e) => e.event === "review_comment_sent").length,
		};
	};
}
