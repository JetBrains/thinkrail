import type { AppConfig } from "@thinkrail/contracts";
import { withWireAt } from "./wire";

export const CONFIRMED_ANALYTICS_CONFIG = {
	analyticsEnabled: false,
	analyticsConsentConfirmed: true,
};

export const E2E_BASE_CONFIG = {
	...CONFIRMED_ANALYTICS_CONFIG,
	onboardingDismissed: true,
	otherAgentSkills: false,
};

export async function seedAnalyticsConsent(
	baseURL: string | undefined,
	analyticsEnabled: boolean,
	analyticsConsentConfirmed: boolean,
): Promise<AppConfig> {
	return withWireAt(baseURL, (wire) =>
		wire.request("settings.update", {
			config: { analyticsEnabled, analyticsConsentConfirmed },
		}),
	);
}
