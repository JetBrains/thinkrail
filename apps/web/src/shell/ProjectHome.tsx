import { useT } from "@thinkrail/locales/react";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@thinkrail/ui/resizable";
import { type ReactNode, useState } from "react";
import { getStablePreferenceAdapter } from "../clientPreferences";
import { QuietScrollArea } from "../components/QuietScrollArea";
import { ProjectTree } from "../panels/ProjectTree";
import { WelcomePanel } from "../panels/WelcomePanel";
import { selectOnboardingActive, useAppStore } from "../store";
import { useChatActions, useLeftRailItems } from "./extensionEntryPoints";
import { useKeybindingKeys } from "./keybindingState";
import {
	AuxiliaryPaneHeader,
	AuxiliaryPaneHideButton,
	AuxiliaryRail,
	AuxiliaryRailToolButton,
	type AuxiliaryRailToolEntry,
	DEFAULT_LAYOUT_PRESET_ID,
	resolveLayoutPreset,
} from "./layout";
import { hasNativeShortcuts } from "./useAppShortcuts";
import type { CollapsibleRegion } from "./useCollapsibleRegion";

export const PROJECT_HOME_PROJECTS_REGION_ID = "welcome-left";
const PROJECT_HOME_AUTOSAVE_ID = "thinkrail-shell-welcome";
const PROJECTS_PANE_ID = "project-home-projects";
const PROJECTS_RAIL_ENTRY_KEY = "projects";
const PROJECTS_PANE_DEFAULT_PERCENT =
	resolveLayoutPreset(DEFAULT_LAYOUT_PRESET_ID, []).left.width * 100;
const PROJECTS_PANE_MIN_PERCENT = 12;
const WELCOME_MIN_PERCENT = 40;

export function ProjectHome({
	projects,
	main,
}: {
	projects: CollapsibleRegion<HTMLDivElement>;
	main?: ReactNode;
}) {
	const {
		collapsed,
		contentRef,
		onCollapse,
		onDragging,
		onExpand,
		panelRef,
		railRef,
		regionRef,
		toggle,
	} = projects;
	const t = useT();
	const onboarding = useAppStore(selectOnboardingActive);
	const navigation = !onboarding;
	const toggleShortcut = useKeybindingKeys("view.toggleLeft");
	const [nativeShortcuts] = useState(hasNativeShortcuts);
	const [stablePreferences] = useState(getStablePreferenceAdapter);
	const newWorkspaceShortcut = useKeybindingKeys("workspace.new", { browser: !nativeShortcuts });
	const railItems = useLeftRailItems();
	const chatActions = useChatActions();
	const entry: AuxiliaryRailToolEntry = {
		key: PROJECTS_RAIL_ENTRY_KEY,
		region: "left",
		kind: "tool",
		groupId: null,
		tool: "projects",
		tab: null,
		selected: true,
		expanded: !collapsed,
	};
	return (
		<div
			data-testid="welcome-shell-layout"
			data-left-collapsed={collapsed}
			data-onboarding={onboarding || undefined}
			className="flex h-full min-h-0 min-w-0"
		>
			{navigation ? (
				<AuxiliaryRail
					region="left"
					entries={[entry]}
					renderEntry={(_, control) => (
						<AuxiliaryRailToolButton
							ref={railRef}
							entry={entry}
							controls={PROJECTS_PANE_ID}
							control={control}
							shortcut={toggleShortcut}
							onActivate={toggle}
						/>
					)}
					items={railItems}
				/>
			) : null}
			<ResizablePanelGroup
				direction="horizontal"
				autoSaveId={PROJECT_HOME_AUTOSAVE_ID}
				{...(stablePreferences ? { storage: stablePreferences } : {})}
				className="min-h-0 min-w-0 flex-1"
			>
				{navigation ? (
					<>
						<ResizablePanel
							ref={panelRef}
							id="left"
							order={1}
							defaultSize={PROJECTS_PANE_DEFAULT_PERCENT}
							minSize={PROJECTS_PANE_MIN_PERCENT}
							collapsedSize={0}
							collapsible
							onCollapse={onCollapse}
							onExpand={onExpand}
						>
							<section
								ref={regionRef}
								id={PROJECTS_PANE_ID}
								data-region={PROJECTS_PANE_ID}
								data-region-kind="home"
								aria-label={t("shell.projectHome.projects")}
								aria-hidden={collapsed || undefined}
								inert={collapsed ? true : undefined}
								className="flex h-full min-h-0 flex-col bg-container-sidebar-bg"
							>
								<AuxiliaryPaneHeader
									title={t("shell.projectHome.projects")}
									actions={
										<AuxiliaryPaneHideButton
											testId="side-group-fold"
											controls={PROJECTS_PANE_ID}
											shortcut={toggleShortcut}
											onClick={toggle}
										/>
									}
								/>
								<div
									ref={contentRef}
									tabIndex={-1}
									className="flex min-h-0 flex-1 flex-col outline-none"
								>
									<QuietScrollArea
										data-testid="left-nav"
										data-focus-default
										className="min-h-0 flex-1"
										viewportClassName="p-panel-inset"
									>
										<ProjectTree
											newWorkspaceShortcut={newWorkspaceShortcut}
											chatActions={chatActions}
										/>
									</QuietScrollArea>
								</div>
							</section>
						</ResizablePanel>
						<ResizableHandle
							direction="horizontal"
							data-testid="resize-left"
							aria-hidden={collapsed}
							tabIndex={collapsed ? -1 : 0}
							onDragging={onDragging}
							{...(collapsed ? { className: "hidden" } : {})}
						/>
					</>
				) : null}
				<ResizablePanel
					id="welcome"
					order={2}
					defaultSize={100 - PROJECTS_PANE_DEFAULT_PERCENT}
					minSize={WELCOME_MIN_PERCENT}
				>
					<div data-main-area className="h-full min-h-0 bg-container-content-bg">
						{main ?? <WelcomePanel />}
					</div>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}
