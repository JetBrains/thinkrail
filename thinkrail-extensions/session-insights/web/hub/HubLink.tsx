import { RiArrowRightSLine, RiBarChartBoxLine } from "@remixicon/react";
import type { PanelHost } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { HUB_PANEL, type HubIntent } from "./intents";

const TO_PROJECT: HubIntent = { kind: "project", view: "sessions" };

/** A standalone tab's crumb back to the hub: "Insights ›", opening this workspace's hub on its sessions. */
export function HubLink({ host }: { host: PanelHost }) {
	const t = useT();
	return (
		<span className="flex shrink-0 items-center gap-2 text-text-subtle">
			<Button
				variant="ghost"
				size="s"
				iconLeft={RiBarChartBoxLine}
				data-testid="hub-link"
				tooltip={t("sessionInsights.hub.openHub")}
				onClick={() => host.openPanel(HUB_PANEL, {}, undefined, TO_PROJECT)}
			>
				{t("sessionInsights.panel.title")}
			</Button>
			<RiArrowRightSLine aria-hidden className="size-14" />
		</span>
	);
}
