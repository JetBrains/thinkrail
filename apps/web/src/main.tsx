import "./index.css";
import type { AccessWhoami } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AccessScreen, AccessUnanswered, bootAccess, KeptLock, watchAccess } from "./access";
import { initChatPreferencesPersistence } from "./chat/chatPreferences";
import { initModelVisibilityPersistence } from "./chat/modelVisibility";
import { getStablePreferenceAdapter } from "./clientPreferences";
import { ErrorBoundary, setErrorBoundaryReporter } from "./components/ErrorBoundary";
import {
	followInstalledWebExtensions,
	installExtensionHost,
	registerWebExtensions,
} from "./extensions";
import { initializeFonts } from "./fonts";
import { startHostSurface } from "./hostSurface";
import { useLocaleSync } from "./i18n";
import { initNavigation } from "./navigation";
import { initFilesTreePersistence } from "./panels/filesTreeState";
import { initPanelSectionCollapsePersistence } from "./panels/panelSectionCollapse";
import { initProjectExpansionPersistence } from "./panels/projectExpansion";
import { loadProjectWorkspaces } from "./panels/workspaceActions";
import { initSearchPreferences } from "./search";
import { registerServiceWorker } from "./serviceWorker";
import { AppResourceHost } from "./shell/AppResourceHost";
import { initArtifactsPersistence } from "./shell/artifactsPreference";
import { initComposerCollapsePersistence } from "./shell/composerCollapsePreference";
import { installDeepLinks } from "./shell/deepLink";
import { initDensityPersistence } from "./shell/densityPreference";
import { initDiffWrapPersistence } from "./shell/diffWrapPreference";
import { initMarkdownOutlinePersistence } from "./shell/markdownOutlinePreference";
import { preferenceStorage, readPreference, writePreference } from "./shell/preferenceStorage";
import { initResourcesCardEdgePersistence } from "./shell/resourcesCardEdgePreference";
import { initResourcesCardPinPersistence } from "./shell/resourcesCardPinPreference";
import { Shell } from "./shell/Shell";
import { initTerminalCopyOnSelectPersistence } from "./shell/terminalCopyOnSelectPreference";
import { DictationLayer } from "./speech";
import { selectInstalledWebHalves, useAppStore } from "./store";
import { applyThemePreference, initializeThemes, readThemeHint } from "./themes";
import {
	clientErrorReport,
	getTransport,
	initTransport,
	installClientErrorReporting,
	reportClientError,
} from "./transport";

initializeThemes();
applyThemePreference(readThemeHint());
initializeFonts();

const INSTALLED_WEB_HALVES_KEY = "installed-web-halves";

function App() {
	useLocaleSync();
	const t = useT();
	return (
		<ErrorBoundary label={t("app.errorBoundary.label")} reportId="app">
			<TooltipProvider delayDuration={250} skipDelayDuration={400}>
				<AppResourceHost>
					<Shell />
				</AppResourceHost>
				<DictationLayer />
				<KeptLock />
			</TooltipProvider>
		</ErrorBoundary>
	);
}

function AccessApp({ children }: { children: ReactNode }) {
	useLocaleSync();
	return (
		<TooltipProvider delayDuration={250} skipDelayDuration={400}>
			{children}
		</TooltipProvider>
	);
}

let root: Root | null = null;

function render(element: ReactNode): void {
	const container = document.getElementById("root");
	if (!container) return;
	root ??= createRoot(container);
	root.render(<StrictMode>{element}</StrictMode>);
}

const LINK_RETRY_MS = 3_000;

function waitWithLink(holdsLink: boolean): Promise<void> | null {
	if (!holdsLink) return null;
	render(
		<AccessApp>
			<AccessUnanswered />
		</AccessApp>,
	);
	return new Promise((resolve) => setTimeout(resolve, LINK_RETRY_MS));
}

function startApp(who: AccessWhoami | null): void {
	initTransport();
	watchAccess(who, { leave: () => getTransport().leave() });
	installClientErrorReporting();
	setErrorBoundaryReporter((error, reportId) =>
		reportClientError(clientErrorReport("render", error, reportId)),
	);
	initChatPreferencesPersistence();
	initModelVisibilityPersistence();
	initProjectExpansionPersistence();
	initPanelSectionCollapsePersistence();
	initFilesTreePersistence();
	initSearchPreferences();
	initDiffWrapPersistence();
	initMarkdownOutlinePersistence();
	initTerminalCopyOnSelectPersistence();
	initComposerCollapsePersistence();
	initResourcesCardPinPersistence();
	initResourcesCardEdgePersistence();
	initDensityPersistence();
	initArtifactsPersistence();
	initNavigation();
	installDeepLinks();
	registerServiceWorker();
	startHostSurface(loadProjectWorkspaces);
	installExtensionHost();
	registerWebExtensions();
	const preferences = preferenceStorage(getStablePreferenceAdapter());
	const installedWebHalvesReady = followInstalledWebExtensions({
		current: () => selectInstalledWebHalves(useAppStore.getState()),
		unreachable: () => {
			const state = useAppStore.getState();
			return state.status === "disconnected" || state.extensionCatalog === "failed";
		},
		subscribe: (listener) =>
			useAppStore.subscribe((state, previous) => {
				if (
					state.extensionCatalog !== previous.extensionCatalog ||
					state.protocolVersion !== previous.protocolVersion ||
					state.status !== previous.status
				) {
					listener();
				}
			}),
		rememberedAny: () => readPreference(preferences, INSTALLED_WEB_HALVES_KEY) === "true",
		remember: (any) => writePreference(preferences, INSTALLED_WEB_HALVES_KEY, String(any)),
	});
	void installedWebHalvesReady.finally(() => render(<App />));
}

const access = await bootAccess(waitWithLink);
if (access.kind === "app") startApp(access.who ?? null);
else {
	render(
		<AccessApp>
			<AccessScreen boot={access} />
		</AccessApp>,
	);
}
