import "../index.css";
import {
	GATEWAY_ACCESS_ROUTE,
	GATEWAY_CLAIM_PATH,
	GATEWAY_JOIN_PATH,
	GATEWAY_ROUTE,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AccessScreen, bootAccess, setAccessEndpoint } from "@/access";
import { initializeFonts } from "@/fonts";
import { useLocaleSync } from "@/i18n";
import { applyThemePreference, initializeThemes, readThemeHint } from "@/themes";
import { hostDestination } from "./api";
import { GatewayApp, GatewayOpenHost } from "./GatewayApp";

initializeThemes();
applyThemePreference(readThemeHint());
initializeFonts();
setAccessEndpoint({
	route: GATEWAY_ACCESS_ROUTE,
	claimPath: GATEWAY_CLAIM_PATH,
	joinPath: GATEWAY_JOIN_PATH,
	home: GATEWAY_ROUTE,
});

function Page({ children }: { children: ReactNode }) {
	useLocaleSync();
	return <TooltipProvider delayDuration={250}>{children}</TooltipProvider>;
}

function render(element: ReactNode): void {
	const root = document.getElementById("root");
	if (root) createRoot(root).render(<StrictMode>{element}</StrictMode>);
}

const destination = hostDestination(location);
const boot = await bootAccess();
if (boot.kind !== "app") {
	render(
		<Page>
			<AccessScreen boot={boot} />
		</Page>,
	);
} else if (destination || (boot.who && boot.who.principal.role !== "owner")) {
	render(
		<Page>
			<GatewayOpenHost destination={destination} />
		</Page>,
	);
} else {
	render(
		<Page>
			<GatewayApp />
		</Page>,
	);
}
