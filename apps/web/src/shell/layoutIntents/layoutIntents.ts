import { t } from "@thinkrail/locales/react";
import { useEffect } from "react";
import type { LayoutAttention } from "../../lib";
import {
	type EditorTab,
	isFileComparison,
	layoutOpenOptionsForNavigation,
	shouldAdvanceAcceptedNavigation,
	toast,
	useAppStore,
} from "../../store";
import { errorText } from "../../transport";
import { currentChatDestination, hydrateChatResource } from "../chatReconciliation";
import {
	canJoinAuxiliaryGroup,
	closeLayoutTab,
	collectAllGroups,
	createAuxiliaryGroup,
	findAuxiliaryGroup,
	findCenterGroup,
	findLayoutTab,
	findPlacedResource,
	findTabLocation,
	hideAuxiliaryPanels,
	hideBottom,
	hideSide,
	isAuxiliaryRegionShown,
	isLayoutUnavailable,
	keepPreview,
	type LayoutAuxiliaryRegion,
	type LayoutCenterTab,
	type LayoutGroupLocation,
	type LayoutOperationResult,
	type LayoutTabFocusRequest,
	type LayoutTerminalTab,
	moveTabToGroup,
	openCenterTab,
	primaryCenterGroupId,
	reconcileAttention,
	removeSessionLayoutTabs,
	revealPlacedTab,
	revealTool,
	selectTab,
	setAuxiliaryGroupFolded,
	showBottom,
	showSide,
	toggleAuxiliaryPanels,
	type WorkspaceLayoutDocument,
	withAvailablePlacementId,
} from "../layout";
import { terminalLayoutId } from "../terminalReconciliation";

function centerChatTab(
	document: WorkspaceLayoutDocument,
	sessionId: string,
): { groupId: string; tabId: string } | null {
	for (const group of collectAllGroups(document)) {
		if (group.location.area !== "center") continue;
		const tab = group.tabs.find((tab) => tab.kind === "chat" && tab.sessionId === sessionId);
		if (tab) return { groupId: group.location.groupId, tabId: tab.id };
	}
	return null;
}

function preservePassiveAuxiliaryPlacement(
	original: WorkspaceLayoutDocument,
	moved: { document: WorkspaceLayoutDocument },
	location: Exclude<LayoutGroupLocation, { area: "center" }>,
): LayoutOperationResult {
	const previousGroup = findAuxiliaryGroup(original, location.area, location.groupId);
	return {
		document: {
			...moved.document,
			[location.area]: {
				...moved.document[location.area],
				visible: original[location.area].visible,
				groups: moved.document[location.area].groups.map((group) =>
					group.id === previousGroup?.id ? { ...group, folded: previousGroup.folded } : group,
				),
			},
		},
	};
}

export function placeTerminalForIntent(
	document: WorkspaceLayoutDocument,
	attention: LayoutAttention,
	tab: LayoutTerminalTab,
	target: (LayoutGroupLocation & { newPaneBelow?: boolean }) | undefined,
	limits: { maxSideGroups: number; maxBottomGroups: number },
	reveal = true,
): LayoutOperationResult {
	if (target && target.area !== "center" && target.newPaneBelow) {
		const index = document[target.area].groups.findIndex((group) => group.id === target.groupId);
		if (index >= 0) {
			const created = createAuxiliaryGroup(
				document,
				target.area,
				tab,
				index + 1,
				target.area === "bottom" ? limits.maxBottomGroups : limits.maxSideGroups,
			);
			if (!isLayoutUnavailable(created)) return created;
		}
	}
	if (target?.area === "center") {
		const groupId =
			findCenterGroup(document.center, target.groupId)?.id ??
			findCenterGroup(document.center, attention.lastFocusedCenterGroupId)?.id ??
			primaryCenterGroupId(document);
		const moved = moveTabToGroup(document, tab, { area: "center", groupId });
		return !reveal && !isLayoutUnavailable(moved) ? { document: moved.document } : moved;
	}
	if (target) {
		const targetGroup = findAuxiliaryGroup(document, target.area, target.groupId);
		if (targetGroup && canJoinAuxiliaryGroup(targetGroup, tab)) {
			const moved = moveTabToGroup(document, tab, target);
			if (isLayoutUnavailable(moved)) return moved;
			if (!reveal) return preservePassiveAuxiliaryPlacement(document, moved, target);
			const unfolded = setAuxiliaryGroupFolded(moved.document, target.area, target.groupId, false);
			if (isLayoutUnavailable(unfolded)) return moved;
			return {
				...moved,
				document: {
					...unfolded.document,
					[target.area]: { ...unfolded.document[target.area], visible: true },
				},
			};
		}
	}
	const preferredId = attention.lastFocusedSideGroupId.bottom;
	const terminalPanes = document.bottom.groups.filter((group) => canJoinAuxiliaryGroup(group, tab));
	const bottomGroup =
		terminalPanes.find((group) => group.id === preferredId) ?? terminalPanes.at(-1);
	if (bottomGroup) {
		const moved = moveTabToGroup(document, tab, {
			area: "bottom",
			groupId: bottomGroup.id,
		});
		if (isLayoutUnavailable(moved)) return moved;
		if (!reveal) {
			return preservePassiveAuxiliaryPlacement(document, moved, {
				area: "bottom",
				groupId: bottomGroup.id,
			});
		}
		return {
			...moved,
			document: {
				...moved.document,
				bottom: {
					...moved.document.bottom,
					visible: true,
					groups: moved.document.bottom.groups.map((group) =>
						group.id === bottomGroup.id ? { ...group, folded: false } : group,
					),
				},
			},
		};
	}
	const created = createAuxiliaryGroup(document, "bottom", tab, 0, limits.maxBottomGroups);
	if (reveal || isLayoutUnavailable(created)) return created;
	return {
		document: {
			...created.document,
			bottom: { ...created.document.bottom, visible: document.bottom.visible },
		},
	};
}

export function toLayoutTab(tab: EditorTab): LayoutCenterTab | null {
	switch (tab.kind) {
		case "file":
			return { kind: "file", id: tab.id, name: tab.name, path: tab.path };
		case "diff":
			return isFileComparison(tab)
				? { kind: "diff", id: tab.id, name: tab.name, path: tab.path, before: tab.before }
				: { kind: "diff", id: tab.id, name: tab.name, path: tab.path, scope: tab.scope };
		case "changes":
			return { kind: "changes", id: tab.id, name: tab.name, scope: tab.scope };
		case "chat":
			return {
				kind: "chat",
				id: tab.id,
				name: tab.name,
				sessionId: tab.sessionId,
			};
		case "doc": {
			if (!tab.sourceId) return null;
			return {
				kind: "document",
				id: tab.id,
				name: tab.name,
				documentKind: "todo-plan",
				sourceId: tab.sourceId,
				docPath: tab.docPath,
			};
		}
		case "plan":
			return {
				kind: "document",
				id: tab.id,
				name: tab.name,
				documentKind: "todo-plan",
				sourceId: tab.sessionId,
				docPath: "TODO.md",
			};
		case "extension":
			return {
				kind: "extension",
				id: tab.id,
				name: tab.name,
				extension: tab.extension,
				panel: tab.panel,
				titleKey: tab.titleKey,
				params: tab.params,
			};
		case "resource":
			return {
				kind: "resource",
				id: tab.id,
				name: tab.name,
				sessionId: tab.sessionId,
				resource: tab.resource,
				resourceId: tab.resourceId,
			};
	}
}

export function useLayoutIntentProcessing(
	workspaceId: string,
	commit: (
		document: WorkspaceLayoutDocument,
		attention?: LayoutAttention,
		panelsToRestore?: readonly LayoutAuxiliaryRegion[],
	) => void,
	changeAttention: (next: LayoutAttention) => void,
	requestFocus: (request: LayoutTabFocusRequest) => void,
): void {
	const document = useAppStore((state) => state.layoutDocumentsByWorkspace[workspaceId]);
	const attention = useAppStore((state) => state.layoutAttentionByWorkspace[workspaceId]);
	const layoutIntent = useAppStore(
		(state) => state.layoutIntents.find((intent) => intent.workspaceId === workspaceId) ?? null,
	);
	const maxSideGroups = useAppStore((state) => state.localLayoutPreferences.maxSideGroups);
	const maxBottomGroups = useAppStore((state) => state.localLayoutPreferences.maxBottomGroups);
	const terminalReservationPending = useAppStore((state) => {
		if (layoutIntent?.kind !== "place-terminal") return false;
		return (
			state.terminalsByWorkspace[workspaceId]?.some(
				(tab) => tab.tabKey === layoutIntent.tabKey && tab.reservationPending,
			) ?? false
		);
	});

	useEffect(() => {
		if (!layoutIntent || !document || !attention) return;
		const currentState = useAppStore.getState();
		if (
			currentState.layoutDocumentsByWorkspace[workspaceId] !== document ||
			currentState.layoutAttentionByWorkspace[workspaceId] !== attention
		) {
			return;
		}
		if (layoutIntent.kind === "place-terminal" && terminalReservationPending) return;
		if (
			layoutIntent.kind === "select" &&
			layoutIntent.historyRequestId !== undefined &&
			currentState.historyOpenRequest?.id !== layoutIntent.historyRequestId
		) {
			currentState.consumeLayoutIntent(layoutIntent.id);
			return;
		}
		currentState.consumeLayoutIntent(layoutIntent.id);
		const carriesRequestNavigation =
			(layoutIntent.kind === "open" ||
				layoutIntent.kind === "select" ||
				layoutIntent.kind === "place-terminal") &&
			Object.hasOwn(layoutIntent, "navigation");
		const requestNavigation = carriesRequestNavigation ? layoutIntent.navigation : undefined;
		const currentRouting = carriesRequestNavigation
			? layoutOpenOptionsForNavigation(
					useAppStore.getState(),
					workspaceId,
					requestNavigation ?? null,
				)
			: null;
		let result:
			| {
					document: WorkspaceLayoutDocument;
					focusGroupId?: string;
					focusTabId?: string;
					focusOnlyIfLost?: true;
					select?: readonly { location: LayoutGroupLocation; tabId: string }[];
					panelsToRestore?: readonly LayoutAuxiliaryRegion[];
			  }
			| undefined;
		switch (layoutIntent.kind) {
			case "open": {
				const cacheTab = toLayoutTab(layoutIntent.tab);
				if (!cacheTab) break;
				const tab = withAvailablePlacementId(document, cacheTab);
				const anchor = layoutIntent.afterChat
					? centerChatTab(document, layoutIntent.afterChat)
					: null;
				const requestedGroupId =
					anchor?.groupId ?? currentRouting?.targetGroupId ?? layoutIntent.targetGroupId;
				const groupId =
					requestedGroupId && findCenterGroup(document.center, requestedGroupId)
						? requestedGroupId
						: findCenterGroup(document.center, attention.lastFocusedCenterGroupId)
							? attention.lastFocusedCenterGroupId
							: primaryCenterGroupId(document);
				const opened = openCenterTab(
					document,
					tab,
					groupId,
					layoutIntent.intent,
					layoutIntent.claimPreview,
					anchor?.tabId,
				);
				if (!isLayoutUnavailable(opened)) result = opened;
				break;
			}
			case "close":
				if (findTabLocation(document, layoutIntent.tabId)) {
					result = closeLayoutTab(document, layoutIntent.tabId);
				}
				break;
			case "select": {
				const requestedResource = layoutIntent.resource ? toLayoutTab(layoutIntent.resource) : null;
				const placed = requestedResource
					? findPlacedResource(document, requestedResource)
					: findLayoutTab(document, layoutIntent.tabId);
				const selectedTabId = placed?.id;
				if (!selectedTabId) {
					const state = useAppStore.getState();
					const historyRequest = state.historyOpenRequest;
					if (
						layoutIntent.resource?.kind === "chat" &&
						historyRequest !== null &&
						historyRequest.id === layoutIntent.historyRequestId &&
						historyRequest.sessionId === layoutIntent.resource.sessionId
					) {
						state.clearHistoryOpen();
					}
					break;
				}
				const location = findTabLocation(document, selectedTabId);
				if (!location) break;
				if (currentRouting?.activate === false) {
					if (layoutIntent.focus === false) {
						const state = useAppStore.getState();
						const historyRequest = state.historyOpenRequest;
						if (
							placed.kind === "chat" &&
							historyRequest !== null &&
							historyRequest.id === layoutIntent.historyRequestId &&
							historyRequest.sessionId === placed.sessionId
						) {
							state.clearHistoryOpen();
						}
					}
					break;
				}
				let nextDocument = document;
				if (layoutIntent.keep && location.area === "center") {
					const kept = keepPreview(document, location.groupId, selectedTabId);
					if (!isLayoutUnavailable(kept)) nextDocument = kept.document;
				}
				const nextAttention = selectTab(
					attention,
					location,
					selectedTabId,
					layoutIntent.countNavigation ??
						shouldAdvanceAcceptedNavigation(attention, requestNavigation),
				);
				changeAttention(nextAttention);
				if (layoutIntent.focus !== false) {
					requestFocus({ workspaceId, key: layoutIntent.id, location, tabId: selectedTabId });
				}
				if (placed.kind === "chat" && layoutIntent.historyRequestId) {
					const state = useAppStore.getState();
					const historyRequest = state.historyOpenRequest;
					if (
						historyRequest?.id === layoutIntent.historyRequestId &&
						historyRequest.sessionId === placed.sessionId &&
						!state.sessions[placed.sessionId]
					) {
						void hydrateChatResource(workspaceId, placed.sessionId)
							.then((installed) => {
								const latest = useAppStore.getState();
								const latestHistoryRequest = latest.historyOpenRequest;
								if (
									!latestHistoryRequest ||
									latestHistoryRequest.id !== layoutIntent.historyRequestId ||
									latestHistoryRequest.sessionId !== placed.sessionId
								) {
									return;
								}
								const { current } = currentChatDestination(workspaceId, placed, requestNavigation);
								if (installed && current) return;
								if (
									!installed &&
									current &&
									!latest.removedWorkspaceIds[workspaceId] &&
									!latest.deletedSessionsByWorkspace[workspaceId]?.[placed.sessionId]
								) {
									toast.error(
										t("workbench.chat.restoreFailed"),
										t("workbench.chat.openHistoryFailed"),
									);
								}
								latest.clearHistoryOpen();
							})
							.catch((error) => {
								const latest = useAppStore.getState();
								const latestHistoryRequest = latest.historyOpenRequest;
								if (
									!latestHistoryRequest ||
									latestHistoryRequest.id !== layoutIntent.historyRequestId ||
									latestHistoryRequest.sessionId !== placed.sessionId
								) {
									return;
								}
								const { current } = currentChatDestination(workspaceId, placed, requestNavigation);
								if (
									current &&
									!latest.removedWorkspaceIds[workspaceId] &&
									!latest.deletedSessionsByWorkspace[workspaceId]?.[placed.sessionId]
								) {
									toast.error(errorText(error), t("workbench.chat.openHistoryFailed"));
								}
								latest.clearHistoryOpen();
							});
					}
				}
				if (nextDocument !== document) commit(nextDocument);
				break;
			}
			case "reveal-tool": {
				const revealed = revealTool(document, layoutIntent.tool, maxSideGroups, maxBottomGroups);
				if (!isLayoutUnavailable(revealed)) result = revealed;
				break;
			}
			case "remove-session":
				result = { document: removeSessionLayoutTabs(document, layoutIntent.sessionId) };
				break;
			case "place-terminal": {
				const tab = withAvailablePlacementId(document, {
					kind: "terminal" as const,
					id: terminalLayoutId(layoutIntent.tabKey),
					name: layoutIntent.title,
					tabKey: layoutIntent.tabKey,
				});
				const routedCenterGroupId = currentRouting?.targetGroupId;
				const requestedGroupId = routedCenterGroupId ?? layoutIntent.targetGroupId;
				const requestedArea = routedCenterGroupId
					? "center"
					: (layoutIntent.targetArea ?? "center");
				const target = requestedGroupId
					? {
							area: requestedArea,
							groupId: requestedGroupId,
							...(layoutIntent.newPaneBelow && !routedCenterGroupId ? { newPaneBelow: true } : {}),
						}
					: undefined;
				const placed = placeTerminalForIntent(
					document,
					attention,
					tab,
					target,
					{
						maxSideGroups,
						maxBottomGroups,
					},
					layoutIntent.reveal !== false,
				);
				if (!isLayoutUnavailable(placed)) result = placed;
				break;
			}
			case "close-terminal": {
				const tab = collectAllGroups(document)
					.flatMap((group) => group.tabs)
					.find(
						(candidate) =>
							candidate.kind === "terminal" && candidate.tabKey === layoutIntent.tabKey,
					);
				if (tab) result = closeLayoutTab(document, tab.id);
				break;
			}
			case "select-terminal": {
				const tab = collectAllGroups(document)
					.flatMap((group) => group.tabs)
					.find(
						(candidate) =>
							candidate.kind === "terminal" && candidate.tabKey === layoutIntent.tabKey,
					);
				if (!tab) break;
				result = revealPlacedTab(document, tab.id) ?? undefined;
				break;
			}
			case "toggle-side":
				if (isAuxiliaryRegionShown(document[layoutIntent.side])) {
					result = hideSide(document, layoutIntent.side, attention);
				} else {
					const shown = showSide(document, layoutIntent.side, maxSideGroups, attention);
					if (!isLayoutUnavailable(shown)) result = shown;
				}
				break;
			case "toggle-bottom":
				if (isAuxiliaryRegionShown(document.bottom)) {
					result = hideBottom(document, attention);
				} else {
					const shown = showBottom(document, maxSideGroups, maxBottomGroups, attention);
					if (!isLayoutUnavailable(shown)) result = shown;
				}
				break;
			case "toggle-all-panels":
				result =
					toggleAuxiliaryPanels(
						document,
						attention,
						currentState.panelsToRestore,
						maxSideGroups,
						maxBottomGroups,
					) ?? undefined;
				break;
			case "hide-all-panels":
				result =
					hideAuxiliaryPanels(document, attention, currentState.panelsToRestore) ?? undefined;
				break;
		}
		if (!result) return;
		let nextAttention = reconcileAttention(result.document, attention, document);
		for (const { location, tabId } of result.select ?? []) {
			nextAttention = selectTab(nextAttention, location, tabId, false);
		}
		const activateResult =
			layoutIntent.kind === "open"
				? layoutIntent.activate !== false && currentRouting?.activate !== false
				: layoutIntent.kind === "place-terminal" && carriesRequestNavigation
					? currentRouting?.activate !== false
					: true;
		if (activateResult && result.focusGroupId) {
			const focusGroupId = result.focusGroupId;
			const location = result.focusTabId
				? findTabLocation(result.document, result.focusTabId)
				: findCenterGroup(result.document.center, focusGroupId)
					? ({ area: "center", groupId: focusGroupId } as const)
					: ((["left", "right", "bottom"] as const)
							.map((area) =>
								findAuxiliaryGroup(result.document, area, focusGroupId)
									? ({ area, groupId: focusGroupId } as const)
									: null,
							)
							.find((candidate) => candidate !== null) ?? null);
			if (location) {
				if (result.focusTabId) {
					nextAttention = selectTab(
						nextAttention,
						location,
						result.focusTabId,
						(layoutIntent.kind === "open" || layoutIntent.kind === "place-terminal") &&
							layoutIntent.countNavigation !== undefined
							? layoutIntent.countNavigation
							: shouldAdvanceAcceptedNavigation(attention, requestNavigation),
					);
				}
				const openFocus = layoutIntent.kind === "open" ? layoutIntent.focus : undefined;
				if (
					(layoutIntent.kind !== "reveal-tool" || layoutIntent.focus !== false) &&
					openFocus !== "none"
				) {
					requestFocus({
						workspaceId,
						key: layoutIntent.id,
						location,
						...(result.focusTabId ? { tabId: result.focusTabId } : {}),
						...(result.focusOnlyIfLost ? { onlyIfFocusLost: true } : {}),
						...(openFocus === "content" ? { content: true } : {}),
					});
				}
			}
		}
		if (result.document !== document) {
			commit(result.document, nextAttention, result.panelsToRestore);
		} else changeAttention(nextAttention);
	}, [
		attention,
		changeAttention,
		commit,
		document,
		layoutIntent,
		maxBottomGroups,
		maxSideGroups,
		requestFocus,
		terminalReservationPending,
		workspaceId,
	]);
}
