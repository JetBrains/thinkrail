import type { ExtensionCatalogEntry } from "@thinkrail/contracts";
import type {
	PanelDeclaration,
	PanelHost,
	PanelProps,
	PanelToolCall,
} from "@thinkrail/extension-api/web";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import {
	type ComponentType,
	type LazyExoticComponent,
	lazy,
	Suspense,
	useMemo,
	useState,
} from "react";
import { ToolCallPreview } from "../chat/ToolCallPreview";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { findExtensionPanel, type RegisteredPanel, useExtensionPanels } from "../extensions";
import { layoutResourceIdentity } from "../lib";
import { revealArtifactsListing } from "../panels/artifactActions";
import { openFileAtLine, openFileInTab } from "../panels/openTabs";
import { SettingsSection, selectPanelViewState, selectWorkspaceById, useAppStore } from "../store";
import { getTransport, supportsExtensionQuery } from "../transport";
import { extensionBadges } from "./extensionBadges";
import {
	createPanelHost,
	type ExtensionCatalogRead,
	openExtensionPanel,
	useExtensionCatalog,
} from "./extensionPanelHost";
import type { LayoutExtensionTab } from "./layout";
import { paletteNavigator } from "./paletteNavigation";
import { panelIntentKey, panelIntents } from "./panelIntents";

export type ExtensionPanelPlaceholderKind = "unsupported" | "missing" | "disabled" | "failed";

export type ExtensionPanelState =
	| { kind: "loading" }
	| { kind: ExtensionPanelPlaceholderKind }
	| { kind: "ready"; panel: RegisteredPanel; entry: ExtensionCatalogEntry };

export function extensionPanelState(input: {
	panel: RegisteredPanel | undefined;
	protocolVersion: number | null;
	disabled: readonly string[];
	catalog: ExtensionCatalogRead;
}): ExtensionPanelState {
	const { panel, protocolVersion, catalog } = input;
	if (!panel) return { kind: "missing" };
	if (protocolVersion === null) return { kind: "loading" };
	if (!supportsExtensionQuery(protocolVersion)) return { kind: "unsupported" };
	if (input.disabled.includes(panel.extension)) return { kind: "disabled" };
	if (catalog === "loading" || catalog === "failed") return { kind: catalog };
	const installed = panel.generation !== undefined;
	const entry = catalog.find(
		(candidate) =>
			candidate.name === panel.extension &&
			(!installed || (candidate.kind === "installed" && candidate.web !== undefined)),
	);
	return entry ? { kind: "ready", panel, entry } : { kind: "missing" };
}

const PLACEHOLDER_TEXT = {
	unsupported: "shell.extensionPanel.unsupported",
	missing: "shell.extensionPanel.missing",
	disabled: "shell.extensionPanel.disabled",
	failed: "shell.extensionPanel.catalogFailed",
} as const satisfies Record<ExtensionPanelPlaceholderKind, MessageKey>;

export function ExtensionPanelPlaceholder({
	kind,
	onOpenSettings,
	onRetry,
}: {
	kind: ExtensionPanelPlaceholderKind;
	onOpenSettings: () => void;
	onRetry: () => void;
}) {
	const t = useT();
	return (
		<div
			data-testid={`extension-panel-${kind}`}
			className="flex h-full flex-col items-center justify-center gap-8 p-16 text-center text-text-muted"
		>
			<span className="tr-text-ui">{t(PLACEHOLDER_TEXT[kind])}</span>
			{kind === "disabled" ? (
				<>
					<span className="tr-text-metadata">{t("shell.extensionPanel.disabledBody")}</span>
					<Button variant="outline" size="m" onClick={onOpenSettings}>
						{t("shell.extensionPanel.openSettings")}
					</Button>
				</>
			) : kind === "failed" ? (
				<Button variant="outline" size="m" onClick={onRetry}>
					{t("common.retry")}
				</Button>
			) : null}
		</div>
	);
}

const lazyPanels = new WeakMap<PanelDeclaration, LazyExoticComponent<ComponentType<PanelProps>>>();

function lazyPanel(declaration: PanelDeclaration): LazyExoticComponent<ComponentType<PanelProps>> {
	let component = lazyPanels.get(declaration);
	if (!component) {
		component = lazy(declaration.load);
		lazyPanels.set(declaration, component);
	}
	return component;
}

export function ExtensionPanelFrame({
	declaration,
	host,
	params,
	resetKeys,
}: {
	declaration: PanelDeclaration;
	host: PanelHost;
	params: Readonly<Record<string, string>>;
	resetKeys: readonly unknown[];
}) {
	const t = useT();
	const Panel = lazyPanel(declaration);
	return (
		<ErrorBoundary
			label={t(declaration.title)}
			reportId="extension-panel"
			resetKeys={[...resetKeys, declaration]}
		>
			<Suspense
				fallback={
					<LoadingRegion
						rows={12}
						label={t("shell.extensionPanel.loading")}
						className="h-full overflow-hidden p-16"
					/>
				}
			>
				<div data-testid="extension-panel" className="h-full min-h-0">
					<Panel host={host} params={params} />
				</div>
			</Suspense>
		</ErrorBoundary>
	);
}

export function PanelToolCallView({ call }: { call: PanelToolCall }) {
	return (
		<ErrorBoundary
			label={call.toolName}
			reportId="extension-panel-tool-call"
			resetKeys={[call.toolCallId]}
		>
			<div data-testid="extension-panel-tool-call" data-tool={call.toolName}>
				<ToolCallPreview
					toolCallId={call.toolCallId}
					toolName={call.toolName}
					args={call.args}
					result={call.result}
					status={call.status}
					streaming={false}
				/>
			</div>
		</ErrorBoundary>
	);
}

interface LoadedPanelProps {
	workspaceId: string;
	projectId: string;
	panel: RegisteredPanel;
	entry: ExtensionCatalogEntry;
	protocolVersion: number | null;
	params: Readonly<Record<string, string>>;
	viewKey: string;
	resetKeys: readonly unknown[];
}

function LoadedExtensionPanel({
	workspaceId,
	projectId,
	panel,
	entry,
	protocolVersion,
	params,
	viewKey,
	resetKeys,
}: LoadedPanelProps) {
	const extension = panel.extension;
	const apiVersion = entry.apiVersion;
	const [viewState] = useState(() =>
		selectPanelViewState(useAppStore.getState(), workspaceId, viewKey),
	);
	const host = useMemo(
		() =>
			createPanelHost({
				extension,
				request: (query) => getTransport().request("extension.query", query),
				navigate: (workspace, sessionId) =>
					void paletteNavigator.navigateToWorkspace(workspace, sessionId),
				locate: (location) =>
					void paletteNavigator
						.loadWorkspaceRow({ id: location.workspaceId, projectId: location.projectId })
						.then((ok) => {
							if (ok) useAppStore.getState().requestChatLocation(location);
						}),
				openPanel: (id, panelParams, title, intent) => {
					const target = findExtensionPanel(extension, id);
					if (target) openExtensionPanel(workspaceId, target, panelParams, title, intent);
				},
				followIntents: (listener) =>
					panelIntents.follow(panelIntentKey(workspaceId, viewKey), listener),
				renderToolCall: (call) => <PanelToolCallView call={call} />,
				openFile: (target, path, line) => {
					const open = () =>
						void (line === undefined
							? openFileInTab(target, path, "keep")
							: openFileAtLine(target, path, { line }, "keep"));
					const workspace = selectWorkspaceById(useAppStore.getState(), target);
					if (target === workspaceId || !workspace) {
						open();
						return;
					}
					void paletteNavigator
						.navigateToWorkspace({ id: workspace.id, projectId: workspace.projectId })
						.then((ok) => {
							if (ok) open();
						});
				},
				openArtifacts: () => revealArtifactsListing(workspaceId),
				refreshBadge: () => extensionBadges.refresh(extension),
				scope: { workspaceId, projectId },
				hostProtocol: protocolVersion,
				hostApiVersion: apiVersion,
				viewState,
				saveViewState: (state) =>
					useAppStore.getState().savePanelViewState(workspaceId, viewKey, state),
			}),
		[apiVersion, extension, projectId, protocolVersion, viewKey, viewState, workspaceId],
	);
	return (
		<ExtensionPanelFrame
			declaration={panel.declaration}
			host={host}
			params={params}
			resetKeys={resetKeys}
		/>
	);
}

export interface ExtensionPanelGate {
	readonly state: ExtensionPanelState;
	readonly projectId: string | null;
	readonly protocolVersion: number | null;
	readonly retry: () => void;
}

/** What to show for this tab's panel right now. */
function useExtensionPanelGate(
	workspaceId: string,
	extension: string,
	panelId: string,
): ExtensionPanelGate {
	const panel = useExtensionPanels().find(
		(candidate) => candidate.extension === extension && candidate.panel === panelId,
	);
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	const disabled = useAppStore((state) => state.disabledExtensions);
	const projectId = useAppStore(
		(state) => selectWorkspaceById(state, workspaceId)?.projectId ?? null,
	);
	const catalog = useExtensionCatalog(
		panel !== undefined && supportsExtensionQuery(protocolVersion),
	);
	return {
		state: extensionPanelState({ panel, protocolVersion, disabled, catalog: catalog.read }),
		projectId,
		protocolVersion,
		retry: catalog.retry,
	};
}

export function GatedExtensionPanel({
	workspaceId,
	gate,
	params,
	viewKey,
	resetKeys,
}: {
	workspaceId: string;
	gate: ExtensionPanelGate;
	params: Readonly<Record<string, string>>;
	viewKey: string;
	resetKeys: readonly unknown[];
}) {
	const t = useT();
	const { state, projectId } = gate;
	if (state.kind === "ready" && projectId !== null) {
		return (
			<LoadedExtensionPanel
				key={state.panel.generation}
				workspaceId={workspaceId}
				projectId={projectId}
				panel={state.panel}
				entry={state.entry}
				protocolVersion={gate.protocolVersion}
				params={params}
				viewKey={viewKey}
				resetKeys={resetKeys}
			/>
		);
	}
	if (state.kind === "ready" || state.kind === "loading") {
		return (
			<LoadingRegion
				rows={12}
				label={t("shell.extensionPanel.loading")}
				testId="extension-panel-loading"
				className="h-full overflow-hidden p-16"
			/>
		);
	}
	return (
		<ExtensionPanelPlaceholder
			kind={state.kind}
			onOpenSettings={() => useAppStore.getState().openSettings(SettingsSection.Extensions)}
			onRetry={gate.retry}
		/>
	);
}

export function ExtensionPanelBody({
	workspaceId,
	tab,
}: {
	workspaceId: string;
	tab: LayoutExtensionTab;
}) {
	const gate = useExtensionPanelGate(workspaceId, tab.extension, tab.panel);
	return (
		<GatedExtensionPanel
			workspaceId={workspaceId}
			gate={gate}
			params={tab.params}
			viewKey={layoutResourceIdentity(tab)}
			resetKeys={[workspaceId, tab.id]}
		/>
	);
}
