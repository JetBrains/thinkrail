import { RiArrowLeftRightLine, RiBarChartBoxLine, RiFlowChart } from "@remixicon/react";
import { defineWebExtension } from "@thinkrail/extension-sdk/web";
import type { FindingsCountQuery } from "@thinkrail/pi-session-insights/core";
import type { HubIntent } from "./hub/intents";
import { OPEN_SESSIONS, OPEN_SESSIONS_COMMAND, PANEL_COMMANDS, PANEL_SHORTCUTS } from "./keys";

export default defineWebExtension({
	name: "session-insights",
	description: "settings.extensions.session-insights.description",
	title: "sessionInsights.panel.title",
	panels: {
		sessions: {
			title: "sessionInsights.panel.title",
			keywords: "sessionInsights.panel.keywords",
			icon: RiBarChartBoxLine,
			scopes: ["project"],
			rail: { command: OPEN_SESSIONS },
			chatAction: {
				menuLabel: "sessionInsights.hub.openInHub",
				params: () => ({}),
				intent: ({ sessionId }): HubIntent => ({ kind: "session", sessionId }),
			},
			badge: {
				query: "findings.count" satisfies FindingsCountQuery,
				label: "sessionInsights.panel.badge",
			},
			wide: true,
			load: () => import("./hub/HubPanel"),
		},
		session: {
			title: "sessionInsights.session.title",
			icon: RiFlowChart,
			scopes: ["session"],
			wide: true,
			load: () => import("./session/SessionPanel"),
		},
		compare: {
			title: "sessionInsights.compare.title",
			icon: RiArrowLeftRightLine,
			scopes: ["session"],
			wide: true,
			load: () => import("./compare/ComparePanel"),
		},
	},
	commands: [OPEN_SESSIONS_COMMAND, ...PANEL_COMMANDS],
	shortcuts: PANEL_SHORTCUTS,
});
