import type { PanelHost } from "@thinkrail/extension-api/web";
import type {
	ProjectOverviewParams,
	ProjectOverviewQuery,
	ProjectOverviewResult,
	SessionsListScope,
} from "@thinkrail/pi-session-insights/core";
import { API_VERSION } from "../../load";
import { VersionSkew } from "../../session/api";

export const PROJECT_OVERVIEW: ProjectOverviewQuery = "project.overview";

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isProjectOverview(value: unknown): value is ProjectOverviewResult {
	return (
		isObject(value) &&
		value.apiVersion === API_VERSION &&
		isObject(value.state) &&
		isObject(value.digests) &&
		Array.isArray(value.sessions) &&
		Array.isArray(value.recent) &&
		isObject(value.usage) &&
		isObject(value.usage.recent) &&
		isObject(value.usage.all) &&
		"heavy" in value &&
		isObject(value.sources)
	);
}

export async function loadProjectOverview(
	host: PanelHost,
	scope: SessionsListScope,
	signal: AbortSignal,
): Promise<ProjectOverviewResult> {
	const params: ProjectOverviewParams = { scope };
	const value = await host.query(PROJECT_OVERVIEW, params, signal);
	if (!isProjectOverview(value)) throw new VersionSkew();
	return value;
}

/** Ask again while the host's index is not ready or the scope's sessions are still being read. */
export function projectOverviewPending(result: ProjectOverviewResult): boolean {
	return result.heavy === null || result.state.phase !== "ready";
}
