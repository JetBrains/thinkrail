import "../index.css";
import { useT } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyThemePreference, initializeThemes, readThemeHint } from "../themes";
import { HostShell, hostShellBridge } from ".";

initializeThemes();
applyThemePreference(readThemeHint());

function BrowserOnly() {
	const t = useT();
	return (
		<main
			data-testid="host-shell-unavailable"
			className="flex min-h-dvh items-center justify-center bg-container-workspace-bg p-16 tr-text-ui text-text-muted"
		>
			{t("hostShell.browserOnly")}
		</main>
	);
}

const bridge = hostShellBridge();
const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<StrictMode>
			<TooltipProvider delayDuration={250} skipDelayDuration={400}>
				{bridge ? <HostShell bridge={bridge} /> : <BrowserOnly />}
			</TooltipProvider>
		</StrictMode>,
	);
}
