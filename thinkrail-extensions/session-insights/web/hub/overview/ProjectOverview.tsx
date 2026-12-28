import { useT } from "@thinkrail/extension-sdk/i18n";
import { Button } from "@thinkrail/extension-sdk/ui/button";
import { LoadingRegion } from "@thinkrail/extension-sdk/ui/skeleton";
import type { PanelHost } from "@thinkrail/extension-sdk/web";
import type { ProjectOverviewResult } from "@thinkrail/pi-session-insights/core";
import { type ReactNode, useEffect, useState } from "react";
import { listScope, type ScopeKind } from "../../load";
import { type Polled, usePolled } from "../../usePolled";
import type { ProjectView } from "../intents";
import type { HubAction } from "../state";
import { loadProjectOverview, projectOverviewPending, projectOverviewRead } from "./api";
import {
	AbCard,
	FindingsCard,
	HotspotsCard,
	PatternsCard,
	RecentCard,
	readingText,
	UsageCard,
} from "./cards";

/** Where a project Overview card leads: a project view, the table filtered to some sessions, or a session. */
export type ProjectLink =
	| { to: "view"; view: ProjectView }
	| { to: "sessions"; label: string; ids: readonly string[] }
	| { to: "session"; sessionId: string; name: string };

/** What the hub does for a card's link: the same as the matching click elsewhere in the hub. */
export function projectLinkAction(link: ProjectLink): HubAction {
	switch (link.to) {
		case "view":
			return { type: "project", view: link.view };
		case "sessions":
			return { type: "showSessions", label: link.label, ids: link.ids };
		case "session":
			return { type: "openSession", sessionId: link.sessionId, name: link.name };
	}
}

const FAILURE_TEXT = {
	disabled: "sessionInsights.error.disabled",
	updateHost: "sessionInsights.updateHost",
	failed: "sessionInsights.error.failed",
} as const;

function Notice({
	testId,
	alert,
	children,
}: {
	testId: string;
	alert?: boolean;
	children: ReactNode;
}) {
	return (
		<div
			data-testid={testId}
			role={alert ? "alert" : undefined}
			className="flex flex-col items-center justify-center gap-8 p-16 text-center tr-text-ui text-text-muted"
		>
			{children}
		</div>
	);
}

function Loading() {
	const t = useT();
	return (
		<LoadingRegion
			rows={8}
			label={t("sessionInsights.projectOverview.loading")}
			testId="project-overview-loading"
			className="p-16"
		/>
	);
}

/**
 * The six cards in two columns when the pane is wide — What to do over the recent sessions, then usage,
 * hotspots, patterns and A/B — one below. The digests' cards read "Loading…" until the heavy part comes,
 * announced once by a shared status.
 */
export function ProjectOverviewCards({
	result,
	busy = false,
	now,
	onOpen,
}: {
	result: ProjectOverviewResult;
	busy?: boolean;
	now: number;
	onOpen: (link: ProjectLink) => void;
}) {
	const t = useT();
	const props = { result, onOpen };
	return (
		<section
			data-testid="project-overview"
			data-heavy={result.heavy !== null}
			aria-label={t("sessionInsights.projectOverview.region")}
			aria-busy={busy}
			className="grid grid-cols-1 gap-12 p-12 @3xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]"
		>
			<p role="status" data-testid="project-overview-status" className="sr-only">
				{result.heavy === null ? readingText(t, result.digests) : ""}
			</p>
			<div className="flex min-w-0 flex-col gap-12">
				<FindingsCard {...props} />
				<RecentCard {...props} now={now} />
			</div>
			<div className="flex min-w-0 flex-col gap-12">
				<UsageCard {...props} />
				<HotspotsCard {...props} />
				<PatternsCard {...props} />
				<AbCard {...props} />
			</div>
		</section>
	);
}

/** What the Overview shows for each state of its query. */
export function ProjectOverviewBody({
	polled,
	scopeKind,
	now,
	onScope,
	onRetry,
	onOpen,
}: {
	polled: { view: Polled<ProjectOverviewResult>; busy: boolean };
	scopeKind: ScopeKind;
	now: number;
	/** The empty project's *Show all projects*. */
	onScope: (scope: ScopeKind) => void;
	onRetry: () => void;
	onOpen: (link: ProjectLink) => void;
}) {
	const t = useT();
	const { view, busy } = polled;
	switch (view.kind) {
		case "loading":
			return <Loading />;
		case "version":
			return (
				<Notice testId="session-insights-update-host">{t("sessionInsights.updateHost")}</Notice>
			);
		case "error":
			return (
				<Notice testId="project-overview-error" alert>
					<span>{t(FAILURE_TEXT[view.failure])}</span>
					{view.failure === "failed" ? (
						<Button variant="outline" size="m" onClick={onRetry}>
							{t("common.retry")}
						</Button>
					) : null}
				</Notice>
			);
		case "ready": {
			const result = view.value;
			if (result.sessions.length > 0)
				return <ProjectOverviewCards result={result} busy={busy} now={now} onOpen={onOpen} />;
			if (result.state.phase !== "ready") return <Loading />;
			return (
				<Notice testId="project-overview-empty">
					<span>
						{scopeKind === "project"
							? t("sessionInsights.empty.project")
							: t("sessionInsights.empty.all")}
					</span>
					{scopeKind === "project" ? (
						<Button variant="outline" size="m" onClick={() => onScope("all")}>
							{t("sessionInsights.empty.showAll")}
						</Button>
					) : null}
				</Notice>
			);
		}
	}
}

/**
 * The hub's landing: `project.overview` for the scope, asked once the list's fresh answer has come
 * (`indexed`) and again with the statistics' backoff while the scope's sessions are still being read,
 * never in a hidden tab; a scope switch or *Refresh* asks anew and aborts the answer in flight.
 */
export function ProjectOverview({
	host,
	scopeKind,
	attempt,
	indexed,
	now,
	onScope,
	onOpen,
}: {
	host: PanelHost;
	scopeKind: ScopeKind;
	attempt: number;
	indexed: boolean;
	now: number;
	onScope: (scope: ScopeKind) => void;
	onOpen: (link: ProjectLink) => void;
}) {
	const [retry, setRetry] = useState(0);
	const polled = usePolled(
		`overview:${scopeKind}:${host.scope.projectId}:${attempt}:${retry}`,
		indexed,
		(signal) => loadProjectOverview(host, listScope(host, scopeKind), signal),
		projectOverviewPending,
	);
	const read = projectOverviewRead(polled.view);
	useEffect(() => {
		if (read) host.refreshBadge?.();
	}, [host, read]);
	return (
		<div data-testid="project-overview-view" className="@container min-h-0 flex-1 overflow-y-auto">
			<ProjectOverviewBody
				polled={polled}
				scopeKind={scopeKind}
				now={now}
				onScope={onScope}
				onRetry={() => setRetry(retry + 1)}
				onOpen={onOpen}
			/>
		</div>
	);
}
