import { RiArrowRightSLine, RiBarChartBoxLine } from "@remixicon/react";
import { useT } from "@thinkrail/extension-sdk/i18n";
import { Button } from "@thinkrail/extension-sdk/ui/button";
import type { PanelHost } from "@thinkrail/extension-sdk/web";
import { HUB_PANEL, type HubIntent } from "./intents";

const TO_PROJECT: HubIntent = { kind: "project", view: "overview" };

/** A standalone tab's crumb back to the hub: "Insights ›", opening this workspace's hub on its Overview. */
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
