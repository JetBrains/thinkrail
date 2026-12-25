import "../index.css";
import {
	GATEWAY_ACCESS_ROUTE,
	GATEWAY_CLAIM_PATH,
	GATEWAY_JOIN_PATH,
	GATEWAY_ROUTE,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AccessScreen, bootAccess, setAccessEndpoint } from "@/access";
import { initializeFonts } from "@/fonts";
import { useLocaleSync } from "@/i18n";
import { applyThemePreference, initializeThemes, readThemeHint } from "@/themes";
import { hostDestination } from "./api";
import { GatewayApp, GatewayOpenHost, GatewayUnanswered } from "./GatewayApp";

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

const RETRY_MS = 4_000;
let root: Root | null = null;

function render(element: ReactNode): void {
	const container = document.getElementById("root");
	if (!container) return;
	root ??= createRoot(container);
	root.render(<StrictMode>{element}</StrictMode>);
}

/** Tabs that were turned away together do not come back together. */
async function waitForAnswer(): Promise<void> {
	render(
		<Page>
			<GatewayUnanswered />
		</Page>,
	);
	await new Promise((resolve) => setTimeout(resolve, RETRY_MS * (1 + Math.random())));
}

const destination = hostDestination(location);
const boot = await bootAccess(waitForAnswer);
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
