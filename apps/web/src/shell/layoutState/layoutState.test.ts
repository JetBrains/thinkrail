import { beforeEach, describe, expect, test } from "bun:test";
import { layoutResourceIdentity } from "../../lib";
import { useAppStore } from "../../store";
import {
	BUILTIN_LAYOUT_PRESETS,
	closeLayoutTab,
	collectAllGroups,
	findTabLocation,
	hideAuxiliaryPanels,
	openCenterTab,
	resizeBottomRegion,
	resizeSideRegion,
	selectTab,
	toolTab,
	withoutTools,
} from "../layout";
import {
	applyLayoutAttention,
	applyLayoutPresetLocally,
	claimLayoutSurfaceId,
	commitWorkspaceLayout,
	emptyWorkspaceProjection,
	ensureWorkspaceLayoutState,
	initializeLocalLayoutState,
	localLayoutStorageKey,
	PANEL_VIEW_MAX_CHARACTERS,
	resetLayoutStateForTests,
	setLayoutStateStablePreferencesForTests,
	setLayoutStateStorageForTests,
	showProjectsSide,
	workspaceProjectionReference,
} from "./layoutState";

class MemoryStorage implements Storage {
	readonly values = new Map<string, string>();

	get length(): number {
		return this.values.size;
	}

	clear(): void {
		this.values.clear();
	}

	getItem(key: string): string | null {
		return this.values.get(key) ?? null;
	}

	key(index: number): string | null {
		return [...this.values.keys()][index] ?? null;
	}

	removeItem(key: string): void {
		this.values.delete(key);
	}

	setItem(key: string, value: string): void {
		this.values.set(key, value);
	}
}

const endpoint = "http://host.test";

function resetStore(): void {
	useAppStore.setState({
		status: "connected",
		connectionGeneration: 1,
		removedWorkspaceIds: {},
		workbenchFrame: null,
		workspaceViewsByWorkspace: {},
		layoutStateReady: false,
		localLayoutPreferences: {
			defaultPresetId: "balanced",
			maxSideGroups: 6,
			maxBottomGroups: 3,
		},
		layoutDocumentsByWorkspace: {},
		layoutAttentionByWorkspace: {},
		layoutProjectionEpoch: 0,
		panelsToRestore: [],
		workspaceSelectionHistory: [],
		toasts: [],
		panelViewStatesByWorkspace: {},
	});
}

beforeEach(() => {
	resetLayoutStateForTests();
	resetStore();
});

describe("frontend-local layout state", () => {
	test("a document and tool selection publish atomically with sibling fan-out", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "atomic-surface");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("A");
		await ensureWorkspaceLayoutState("B");
		const before = useAppStore.getState();
		const base = before.layoutDocumentsByWorkspace.A;
		const attention = before.layoutAttentionByWorkspace.A;
		if (!base || !attention) throw new Error("Missing fixture");
		const group = collectAllGroups(base).find(
			(candidate) =>
				candidate.location.area !== "center" &&
				candidate.tabs.filter((tab) => tab.kind === "tool").length > 1,
		);
		if (!group) throw new Error("Missing mixed tool group");
		const tool = group.tabs.find(
			(tab) => tab.kind === "tool" && tab.id !== attention.selectedByGroup[group.location.groupId],
		);
		if (!tool) throw new Error("Missing alternate tool");
		const changes: {
			width: number | undefined;
			selected: string | undefined;
			sibling: string | undefined;
		}[] = [];
		const unsubscribe = useAppStore.subscribe((state) =>
			changes.push({
				width: state.workbenchFrame?.left.width,
				selected: state.layoutAttentionByWorkspace.A?.selectedByGroup[group.location.groupId],
				sibling: state.layoutAttentionByWorkspace.B?.selectedByGroup[group.location.groupId],
			}),
		);
		try {
			await commitWorkspaceLayout("A", resizeSideRegion(base, "left", 0.31), {
				baseDocument: base,
				attention: selectTab(attention, group.location, tool.id),
			});
		} finally {
			unsubscribe();
		}
		expect(changes).toEqual([{ width: 0.31, selected: tool.id, sibling: tool.id }]);
	});

	test("two edits from one render of a page with hidden tools both stay", async () => {
		await ensureWorkspaceLayoutState("A");
		const base = useAppStore.getState().layoutDocumentsByWorkspace.A;
		if (!base) throw new Error("Missing fixture");
		const rendered = withoutTools(base, ["specs", "files", "review", "artifacts"]);
		const options = { baseDocument: base };
		await commitWorkspaceLayout("A", resizeSideRegion(rendered, "right", 0.37), options);
		await commitWorkspaceLayout("A", resizeSideRegion(rendered, "left", 0.31), options);
		const stored = useAppStore.getState().layoutDocumentsByWorkspace.A;
		expect([stored?.left.width, stored?.right.width]).toEqual([0.31, 0.37]);
	});

	test("retired recall and mixed-pane fields in saved state are dropped, and a terminal saved inside a tool pane rehomes", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "retired-fields");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const doc = await ensureWorkspaceLayoutState("A");
		await commitWorkspaceLayout("A", resizeSideRegion(doc, "left", 0.33));
		const key = localLayoutStorageKey(endpoint, "retired-fields");
		const raw = local.getItem(key);
		if (!raw) throw new Error("Missing persistence");
		const stored = JSON.parse(raw) as {
			frame: { right: { groups: { id: string; tools: unknown[] }[] } };
			viewsByWorkspace: Record<string, { groups: Record<string, Record<string, unknown>> }>;
			attentionByWorkspace: Record<string, Record<string, unknown>>;
		};
		const attention = stored.attentionByWorkspace.A;
		if (!attention) throw new Error("Missing persisted attention");
		attention.lastTerminalByGroup = { invalid: 42, unknown: "missing" };
		const toolPane = stored.frame.right.groups.find((group) => group.tools.length > 0);
		if (!toolPane) throw new Error("Missing right tool pane");
		stored.viewsByWorkspace.A = {
			groups: {
				[toolPane.id]: {
					tabs: [{ kind: "terminal", id: "terminal:legacy", name: "Legacy", tabKey: "legacy" }],
					beforeToolByTabId: { "terminal:legacy": "specs" },
				},
			},
		};
		local.setItem(key, JSON.stringify(stored));
		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const restored = await ensureWorkspaceLayoutState("A");
		expect(restored.left.width).toBe(0.33);
		expect(
			"lastTerminalByGroup" in (useAppStore.getState().layoutAttentionByWorkspace.A ?? {}),
		).toBe(false);
		const location = findTabLocation(restored, "terminal:legacy");
		expect(location?.area).toBe("bottom");
		const view = useAppStore.getState().workspaceViewsByWorkspace.A;
		expect(JSON.stringify(view)).not.toContain("beforeToolByTabId");
		expect(
			collectAllGroups(restored)
				.find((group) => group.location.groupId === toolPane.id)
				?.tabs.some((tab) => tab.kind === "terminal"),
		).toBe(false);
	});

	test("a copied live surface id is reminted while an available reload id is retained", async () => {
		const copied = new MemoryStorage();
		copied.setItem("thinkrail:layout-surface-id", "surface-a");
		const occupied = new Set(["surface-a"]);
		const reminted = await claimLayoutSurfaceId(copied, async (id) => {
			if (occupied.has(id)) return false;
			occupied.add(id);
			return true;
		});
		expect(reminted).not.toBe("surface-a");
		expect(copied.getItem("thinkrail:layout-surface-id")).toBe(reminted);

		const reload = new MemoryStorage();
		reload.setItem("thinkrail:layout-surface-id", "surface-reload");
		expect(await claimLayoutSurfaceId(reload, async () => true)).toBe("surface-reload");
	});

	test("local preferences persist before any workspace is opened", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await initializeLocalLayoutState();
		useAppStore.getState().setLocalLayoutPreferences({
			defaultPresetId: "focused",
			maxSideGroups: 8,
			maxBottomGroups: 4,
		});

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await initializeLocalLayoutState();
		expect(useAppStore.getState().localLayoutPreferences).toEqual({
			defaultPresetId: "focused",
			maxSideGroups: 8,
			maxBottomGroups: 4,
		});
	});

	test("a pristine surface initializes a Balanced workspace locally without transport", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const first = await ensureWorkspaceLayoutState("workspace");
		const second = await ensureWorkspaceLayoutState("workspace");

		expect(first.center).toMatchObject({ kind: "group", tabs: [] });
		expect(first.left.groups[0]?.tabs).toEqual([toolTab("projects")]);
		expect(first.right.groups.flatMap((group) => group.tabs)).toEqual([
			toolTab("specs"),
			toolTab("files"),
			toolTab("artifacts"),
			toolTab("plan"),
			toolTab("context"),
			toolTab("resources"),
			toolTab("review"),
		]);
		expect(first.bottom).toMatchObject({ visible: true, groups: [{ tabs: [] }] });
		expect(second).toBe(first);
		expect(local.getItem(localLayoutStorageKey(endpoint, "surface-a"))).not.toBeNull();
	});

	test("a ready layout installs a new workspace view", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await initializeLocalLayoutState();

		const state = useAppStore.getState();
		expect(state.layoutStateReady).toBe(true);
		expect(state.workbenchFrame).not.toBeNull();
		const document = await ensureWorkspaceLayoutState("new-workspace");

		expect(useAppStore.getState().layoutDocumentsByWorkspace["new-workspace"]).toBe(document);
	});

	test("tool attention changes fan out to other workspace views", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("A");
		await ensureWorkspaceLayoutState("B");

		const state = useAppStore.getState();
		const document = state.layoutDocumentsByWorkspace.A;
		const attention = state.layoutAttentionByWorkspace.A;
		if (!document || !attention) throw new Error("missing workspace A state");
		const group = collectAllGroups(document).find(
			(candidate) =>
				candidate.location.area !== "center" &&
				candidate.tabs.filter((tab) => tab.kind === "tool").length >= 2,
		);
		if (!group) throw new Error("missing multi-tool side group");
		const selectedTool = group.tabs.find(
			(tab) => tab.kind === "tool" && tab.id !== attention.selectedByGroup[group.location.groupId],
		);
		if (selectedTool?.kind !== "tool") {
			throw new Error("missing alternate tool in side group");
		}
		const next = selectTab(attention, group.location, selectedTool.id);

		applyLayoutAttention("A", next);

		const after = useAppStore.getState();
		expect(after.layoutAttentionByWorkspace.A).toEqual(next);
		expect(after.layoutAttentionByWorkspace.B?.selectedByGroup[group.location.groupId]).toBe(
			selectedTool.id,
		);
	});

	test("re-applying unchanged attention writes nothing to the store", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("A");
		const before = useAppStore.getState();
		const attention = before.layoutAttentionByWorkspace.A;
		const document = before.layoutDocumentsByWorkspace.A;
		if (!attention || !document) throw new Error("missing workspace A state");
		const center = collectAllGroups(document).find((group) => group.location.area === "center");
		if (!center) throw new Error("missing center group");
		let writes = 0;
		const unsubscribe = useAppStore.subscribe(() => {
			writes += 1;
		});

		applyLayoutAttention("A", attention);
		applyLayoutAttention("A", { ...attention, selectedByGroup: { ...attention.selectedByGroup } });
		applyLayoutAttention(
			"A",
			selectTab(attention, center.location, center.tabs[0]?.id ?? "", false),
		);
		unsubscribe();

		expect(writes).toBe(0);
		expect(useAppStore.getState().layoutAttentionByWorkspace.A).toBe(attention);
	});

	test("tool attention fan-out preserves a selected terminal in a mixed side group", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("A");
		await ensureWorkspaceLayoutState("B");

		const initial = useAppStore.getState();
		const documentA = initial.layoutDocumentsByWorkspace.A;
		const attentionA = initial.layoutAttentionByWorkspace.A;
		const documentB = initial.layoutDocumentsByWorkspace.B;
		if (!documentA || !attentionA || !documentB) throw new Error("missing workspace state");
		const group = collectAllGroups(documentA).find(
			(candidate) =>
				candidate.location.area !== "center" &&
				candidate.tabs.filter((tab) => tab.kind === "tool").length >= 2,
		);
		if (!group) throw new Error("missing multi-tool side group");
		const targetGroup = collectAllGroups(documentB).find(
			(candidate) => candidate.location.groupId === group.location.groupId,
		);
		if (!targetGroup) throw new Error("missing corresponding side group");
		const terminalId = "terminal:layout-test";
		targetGroup.tabs.push({
			kind: "terminal",
			id: terminalId,
			name: "Layout test terminal",
			tabKey: "layout-test",
		});
		await commitWorkspaceLayout("B", documentB);
		const afterCommit = useAppStore.getState();
		const attentionB = afterCommit.layoutAttentionByWorkspace.B;
		if (!attentionB) throw new Error("missing workspace B attention");
		afterCommit.setLayoutAttention("B", selectTab(attentionB, group.location, terminalId));

		const selectedTool = group.tabs.find(
			(tab) => tab.kind === "tool" && tab.id !== attentionA.selectedByGroup[group.location.groupId],
		);
		if (selectedTool?.kind !== "tool") {
			throw new Error("missing alternate tool in side group");
		}
		applyLayoutAttention("A", selectTab(attentionA, group.location, selectedTool.id));

		expect(
			useAppStore.getState().layoutAttentionByWorkspace.B?.selectedByGroup[group.location.groupId],
		).toBe(terminalId);
	});

	test("a first-visit projection matches the installed workspace view", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await initializeLocalLayoutState();

		const frame = useAppStore.getState().workbenchFrame;
		if (!frame) throw new Error("The local workbench frame is not ready");
		const pending = emptyWorkspaceProjection(frame);
		const installed = await ensureWorkspaceLayoutState("first-visit");

		expect(installed).toEqual(pending.document);
		expect(useAppStore.getState().layoutAttentionByWorkspace["first-visit"]).toEqual(
			pending.attention,
		);
	});

	test("a first visit inherits the most recently active workspace tool selection", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("A");
		const initial = useAppStore.getState();
		const document = initial.layoutDocumentsByWorkspace.A;
		const attention = initial.layoutAttentionByWorkspace.A;
		const frame = initial.workbenchFrame;
		if (!document || !attention || !frame) throw new Error("missing workspace A state");
		const group = collectAllGroups(document).find(
			(candidate) =>
				candidate.location.area !== "center" &&
				candidate.tabs.filter((tab) => tab.kind === "tool").length >= 2,
		);
		if (!group) throw new Error("missing multi-tool side group");
		const selectedTool = group.tabs.find(
			(tab) => tab.kind === "tool" && tab.id !== attention.selectedByGroup[group.location.groupId],
		);
		if (selectedTool?.kind !== "tool") {
			throw new Error("missing alternate tool in side group");
		}
		applyLayoutAttention("A", selectTab(attention, group.location, selectedTool.id));
		useAppStore.setState({ workspaceSelectionHistory: ["A"] });

		const reference = workspaceProjectionReference("C");
		const pending = emptyWorkspaceProjection(frame, reference);
		const installed = await ensureWorkspaceLayoutState("C");

		expect(reference?.document).toBe(document);
		expect(pending.attention.selectedByGroup[group.location.groupId]).toBe(selectedTool.id);
		expect(installed).toEqual(pending.document);
		expect(useAppStore.getState().layoutAttentionByWorkspace.C).toEqual(pending.attention);
	});

	test("an invalid local frame falls back directly to Balanced", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		local.setItem(
			localLayoutStorageKey(endpoint, "surface-a"),
			JSON.stringify({
				version: 1,
				frame: {
					version: 1,
					center: { kind: "group", id: "center", tabs: ["not-frame-state"] },
					left: { visible: false, width: 0.2, groups: [] },
					right: { visible: false, width: 0.2, groups: [] },
					bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
					toolRestoreTargets: {},
				},
				viewsByWorkspace: {},
				attentionByWorkspace: {},
				preferences: {
					defaultPresetId: "balanced",
					maxSideGroups: 6,
					maxBottomGroups: 3,
				},
			}),
		);
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.center).toMatchObject({ kind: "group", tabs: [] });
		expect(restored.left.groups[0]?.tabs).toEqual([toolTab("projects")]);
		expect(restored.bottom.visible).toBe(true);
	});

	test("a persisted changes review tab survives reload as a preview-eligible center tab", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const initial = await ensureWorkspaceLayoutState("workspace");
		if (initial.center.kind !== "group") throw new Error("expected a single center group");
		const opened = openCenterTab(
			initial,
			{ kind: "changes", id: "ws:changes:branch", name: "Changes", scope: { kind: "branch" } },
			initial.center.id,
			"preview",
		);
		if (!("document" in opened)) throw new Error(opened.reason);
		await commitWorkspaceLayout("workspace", opened.document);

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.center).toMatchObject({
			kind: "group",
			previewTabId: "ws:changes:branch",
			tabs: [{ kind: "changes", id: "ws:changes:branch", scope: { kind: "branch" } }],
		});
	});

	test("a persisted resource preview tab survives reload as the group's preview, without its display name", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const initial = await ensureWorkspaceLayoutState("workspace");
		if (initial.center.kind !== "group") throw new Error("expected a single center group");
		const tab = {
			kind: "resource",
			id: "ws:resource:cmd",
			name: "curl -H 'Authorization: Bearer SECRET-TOKEN' https://api.example",
			sessionId: "parent",
			resource: "command",
			resourceId: "cmd",
		} as const;
		const opened = openCenterTab(initial, tab, initial.center.id, "preview");
		if (!("document" in opened)) throw new Error(opened.reason);
		await commitWorkspaceLayout("workspace", opened.document);
		expect(
			[...Array(local.length).keys()].map((index) => local.getItem(local.key(index) ?? "")).join(),
		).not.toContain("SECRET-TOKEN");

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.center).toMatchObject({
			kind: "group",
			previewTabId: tab.id,
			tabs: [{ ...tab, name: "" }],
		});
	});

	test("a persisted extension tab survives reload with its params, even for an extension this build lacks", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const initial = await ensureWorkspaceLayoutState("workspace");
		if (initial.center.kind !== "group") throw new Error("expected a single center group");
		const tab = {
			kind: "extension",
			id: "ws:extension:not-bundled",
			name: "",
			extension: "not-bundled",
			panel: "overview",
			titleKey: "notBundled.panel.title",
			params: { view: "table", sort: "start" },
		} as const;
		const opened = openCenterTab(initial, tab, initial.center.id, "preview");
		if (!("document" in opened)) throw new Error(opened.reason);
		await commitWorkspaceLayout("workspace", opened.document);

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.center).toMatchObject({ kind: "group", tabs: [tab] });
		expect(restored.center.kind === "group" && restored.center.previewTabId).toBeFalsy();
	});

	test.each([
		["flat string params", { view: "table" }, true],
		["a non-string param", { view: 1 }, false],
		["a nested param", { view: { kind: "table" } }, false],
		["missing params", undefined, false],
	])(
		"an extension tab with %s decodes only while its params are a flat string map",
		async (_label, params, valid) => {
			const local = new MemoryStorage();
			const session = new MemoryStorage();
			session.setItem("thinkrail:layout-surface-id", "surface-a");
			setLayoutStateStorageForTests({ local, session }, endpoint);
			const initial = await ensureWorkspaceLayoutState("workspace");
			if (initial.center.kind !== "group") throw new Error("expected a single center group");
			const centerId = initial.center.id;
			await commitWorkspaceLayout("workspace", resizeSideRegion(initial, "left", 0.31));
			const key = localLayoutStorageKey(endpoint, "surface-a");
			const raw = local.getItem(key);
			if (!raw) throw new Error("Missing persistence");
			const stored = JSON.parse(raw) as { viewsByWorkspace: Record<string, unknown> };
			stored.viewsByWorkspace.workspace = {
				groups: {
					[centerId]: {
						tabs: [
							{
								kind: "extension",
								id: "ws:extension:bad",
								name: "",
								extension: "insights",
								panel: "sessions",
								titleKey: "common.retry",
								...(params === undefined ? {} : { params }),
							},
						],
					},
				},
			};
			local.setItem(key, JSON.stringify(stored));

			resetLayoutStateForTests();
			resetStore();
			setLayoutStateStorageForTests({ local, session }, endpoint);

			const restored = await ensureWorkspaceLayoutState("workspace");
			expect(restored.left.width === 0.31).toBe(valid);
			expect(restored.center.kind === "group" && restored.center.tabs.length).toBe(valid ? 1 : 0);
		},
	);

	test("an extension tab's saved view survives reload; a closed tab's, an oversized or a malformed one does not", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const initial = await ensureWorkspaceLayoutState("workspace");
		if (initial.center.kind !== "group") throw new Error("expected a single center group");
		const hub = {
			kind: "extension",
			id: "ws:extension:hub",
			name: "",
			extension: "insights",
			panel: "sessions",
			titleKey: "common.retry",
			params: {},
		} as const;
		const big = { ...hub, id: "ws:extension:big", params: { sessionId: "s1" } };
		const first = openCenterTab(initial, hub, initial.center.id, "keep");
		if (!("document" in first)) throw new Error(first.reason);
		const second = openCenterTab(first.document, big, initial.center.id, "keep");
		if (!("document" in second)) throw new Error(second.reason);
		await commitWorkspaceLayout("workspace", second.document);
		const hubKey = layoutResourceIdentity(hub);
		const bigKey = layoutResourceIdentity(big);
		const state = useAppStore.getState();
		state.savePanelViewState("workspace", hubKey, { open: ["s1", "s2"], route: "s2" });
		state.savePanelViewState("workspace", bigKey, { blob: "x".repeat(PANEL_VIEW_MAX_CHARACTERS) });
		state.savePanelViewState("workspace", "gone", { stale: true });
		await Bun.sleep(450);

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("workspace");
		expect(useAppStore.getState().panelViewStatesByWorkspace.workspace).toEqual({
			[hubKey]: { open: ["s1", "s2"], route: "s2" },
		});

		const key = localLayoutStorageKey(endpoint, "surface-a");
		const stored = JSON.parse(local.getItem(key) ?? "{}") as Record<string, unknown>;
		local.setItem(key, JSON.stringify({ ...stored, panelViewsByWorkspace: ["not", "a", "map"] }));
		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.center.kind === "group" && restored.center.tabs.length).toBe(2);
		expect(useAppStore.getState().panelViewStatesByWorkspace).toEqual({});
	});

	test("leaving the page writes a panel view still waiting for its coalesced save", async () => {
		const page = new EventTarget();
		const globals = globalThis as { window?: unknown };
		const previous = globals.window;
		globals.window = page;
		try {
			const local = new MemoryStorage();
			const session = new MemoryStorage();
			session.setItem("thinkrail:layout-surface-id", "surface-a");
			setLayoutStateStorageForTests({ local, session }, endpoint);
			const initial = await ensureWorkspaceLayoutState("workspace");
			if (initial.center.kind !== "group") throw new Error("expected a single center group");
			const hub = {
				kind: "extension",
				id: "ws:extension:hub",
				name: "",
				extension: "insights",
				panel: "sessions",
				titleKey: "common.retry",
				params: {},
			} as const;
			const opened = openCenterTab(initial, hub, initial.center.id, "keep");
			if (!("document" in opened)) throw new Error(opened.reason);
			await commitWorkspaceLayout("workspace", opened.document);
			useAppStore
				.getState()
				.savePanelViewState("workspace", layoutResourceIdentity(hub), { route: "s1" });
			const key = localLayoutStorageKey(endpoint, "surface-a");
			expect(local.getItem(key)).not.toContain("panelViewsByWorkspace");

			page.dispatchEvent(new Event("pagehide"));

			expect(local.getItem(key)).toContain('"route":"s1"');
		} finally {
			resetLayoutStateForTests();
			globals.window = previous;
		}
	});

	test("reload restores the same surface without another host read", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const initial = await ensureWorkspaceLayoutState("workspace");
		await commitWorkspaceLayout("workspace", resizeSideRegion(initial, "left", 0.31));

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, endpoint);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.left.width).toBe(0.31);
	});

	test("native stable preferences restore layout after the host port changes", async () => {
		const stablePreferences = new MemoryStorage();
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		setLayoutStateStorageForTests({ local, session }, "http://127.0.0.1:4311");
		setLayoutStateStablePreferencesForTests(stablePreferences);
		const initial = await ensureWorkspaceLayoutState("workspace");
		await commitWorkspaceLayout("workspace", resizeSideRegion(initial, "left", 0.29));

		resetLayoutStateForTests();
		resetStore();
		setLayoutStateStorageForTests({ local, session }, "http://127.0.0.1:5099");
		setLayoutStateStablePreferencesForTests(stablePreferences);

		const restored = await ensureWorkspaceLayoutState("workspace");
		expect(restored.left.width).toBe(0.29);
		expect(local.length).toBe(0);
		expect(session.length).toBe(0);
	});

	test("panel views give way before the native cap: the active workspace's first, then none", async () => {
		const stablePreferences = new MemoryStorage();
		setLayoutStateStorageForTests(
			{ local: new MemoryStorage(), session: new MemoryStorage() },
			"http://127.0.0.1:4311",
		);
		setLayoutStateStablePreferencesForTests(stablePreferences);
		const hub = {
			kind: "extension",
			id: "ws:extension:hub",
			name: "",
			extension: "insights",
			panel: "sessions",
			titleKey: "common.retry",
			params: {},
		} as const;
		const workspaces = Array.from({ length: 20 }, (_, index) => `w${index}`);
		for (const workspaceId of workspaces) {
			const initial = await ensureWorkspaceLayoutState(workspaceId);
			if (initial.center.kind !== "group") throw new Error("expected a single center group");
			const opened = openCenterTab(initial, hub, initial.center.id, "keep");
			if (!("document" in opened)) throw new Error(opened.reason);
			await commitWorkspaceLayout(workspaceId, opened.document);
			useAppStore.getState().savePanelViewState(workspaceId, layoutResourceIdentity(hub), {
				blob: workspaceId.padEnd(PANEL_VIEW_MAX_CHARACTERS - 32, "x"),
			});
		}
		const stored = () =>
			JSON.parse(stablePreferences.getItem("workbench-layout") ?? "{}") as {
				panelViewsByWorkspace?: Record<string, unknown>;
				viewsByWorkspace?: Record<string, unknown>;
			};
		const toasts = useAppStore.getState().toasts.length;

		useAppStore.setState({ activeWorkspaceId: "w3" });
		const document = useAppStore.getState().layoutDocumentsByWorkspace.w3;
		if (!document) throw new Error("missing w3");
		await commitWorkspaceLayout("w3", resizeSideRegion(document, "left", 0.29));
		expect(Object.keys(stored().panelViewsByWorkspace ?? {})).toEqual(["w3"]);
		expect(Object.keys(stored().viewsByWorkspace ?? {})).toHaveLength(20);

		useAppStore.setState({ activeWorkspaceId: null });
		await commitWorkspaceLayout("w3", resizeSideRegion(document, "left", 0.3));
		expect(stored().panelViewsByWorkspace).toBeUndefined();
		expect(useAppStore.getState().toasts).toHaveLength(toasts);
	});

	test("oversized native documents fail visibly without a partial preference write", async () => {
		const stablePreferences = new MemoryStorage();
		setLayoutStateStorageForTests(
			{ local: new MemoryStorage(), session: new MemoryStorage() },
			"http://127.0.0.1:4311",
		);
		setLayoutStateStablePreferencesForTests(stablePreferences);
		await initializeLocalLayoutState();

		const oversizedWorkspaceId = `workspace-${"x".repeat(256 * 1024)}`;
		useAppStore.setState({
			workspaceViewsByWorkspace: { [oversizedWorkspaceId]: { groups: {} } },
		});

		expect(stablePreferences.length).toBe(0);
		expect(useAppStore.getState().toasts.at(-1)).toMatchObject({
			title: "Couldn't save the local layout",
			message: "The local layout is too large to save in this native window",
		});
	});

	test("a stale region callback rebases its change without reverting a newer frame region", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const base = await ensureWorkspaceLayoutState("workspace");

		await commitWorkspaceLayout("workspace", resizeBottomRegion(base, 0.45), {
			baseDocument: base,
		});
		await commitWorkspaceLayout("workspace", resizeSideRegion(base, "left", 0.31), {
			baseDocument: base,
		});

		const current = useAppStore.getState().layoutDocumentsByWorkspace.workspace;
		expect(current?.bottom.height).toBe(0.45);
		expect(current?.left.width).toBe(0.31);
	});

	test("geometry-only frame commits keep the projection epoch while shape changes advance it", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const base = await ensureWorkspaceLayoutState("workspace");
		const epoch = useAppStore.getState().layoutProjectionEpoch;

		const resized = await commitWorkspaceLayout(
			"workspace",
			resizeBottomRegion(resizeSideRegion(base, "left", 0.31), 0.4),
		);
		expect(resized.left.width).toBe(0.31);
		expect(useAppStore.getState().layoutProjectionEpoch).toBe(epoch);

		await commitWorkspaceLayout("workspace", {
			...resized,
			left: { ...resized.left, visible: false },
		});
		expect(useAppStore.getState().layoutProjectionEpoch).toBe(epoch + 1);
	});

	test("the panes' restore memory installs with its frame, clears once a pane shows, and is never persisted", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-panels");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		const base = await ensureWorkspaceLayoutState("workspace");
		const attention = useAppStore.getState().layoutAttentionByWorkspace.workspace;
		if (!attention) throw new Error("Missing fixture");
		const hidden = hideAuxiliaryPanels(base, attention, []);
		if (!hidden) throw new Error("expected the Balanced panes to hide");
		const changes: (readonly string[])[] = [];
		const unsubscribe = useAppStore.subscribe((state, previous) => {
			if (state.workbenchFrame !== previous.workbenchFrame) changes.push(state.panelsToRestore);
		});
		try {
			await commitWorkspaceLayout("workspace", hidden.document, {
				panelsToRestore: hidden.panelsToRestore,
			});
		} finally {
			unsubscribe();
		}
		expect(changes).toEqual([["left", "right", "bottom"]]);
		expect(local.values.size).toBeGreaterThan(0);
		for (const raw of local.values.values()) expect(raw).not.toContain("panelsToRestore");

		const current = useAppStore.getState().layoutDocumentsByWorkspace.workspace;
		if (!current) throw new Error("Missing committed document");
		await commitWorkspaceLayout("workspace", resizeSideRegion(current, "left", 0.3));
		expect(useAppStore.getState().panelsToRestore).toEqual(["left", "right", "bottom"]);
		const latest = useAppStore.getState().layoutDocumentsByWorkspace.workspace;
		if (!latest) throw new Error("Missing committed document");
		await commitWorkspaceLayout("workspace", {
			...latest,
			right: { ...latest.right, visible: true },
		});
		expect(useAppStore.getState().panelsToRestore).toEqual([]);
	});

	test("a newly shown singleton tool cannot collide with a hidden workspace resource", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		await ensureWorkspaceLayoutState("workspace-one");
		await ensureWorkspaceLayoutState("workspace-two");
		const withReview = useAppStore.getState().layoutDocumentsByWorkspace["workspace-one"];
		if (!withReview) throw new Error("missing first workspace");
		await commitWorkspaceLayout(
			"workspace-one",
			closeLayoutTab(withReview, "tool:review").document,
		);

		const hidden = structuredClone(
			useAppStore.getState().layoutDocumentsByWorkspace["workspace-two"],
		);
		if (hidden?.center.kind !== "group") throw new Error("missing hidden group");
		hidden.center.tabs = [
			{
				kind: "terminal",
				id: "tool:review",
				name: "Collision",
				tabKey: "collision",
			},
		];
		delete hidden.center.previewTabId;
		await commitWorkspaceLayout("workspace-two", hidden);

		const active = structuredClone(
			useAppStore.getState().layoutDocumentsByWorkspace["workspace-one"],
		);
		if (!active?.right.groups[0]) throw new Error("missing active right group");
		active.right.groups[0].tabs.push(toolTab("review"));
		const activeAttention = useAppStore.getState().layoutAttentionByWorkspace["workspace-one"];
		if (!activeAttention) throw new Error("Missing active attention");
		await commitWorkspaceLayout("workspace-one", active, {
			attention: selectTab(
				activeAttention,
				{ area: "right", groupId: active.right.groups[0].id },
				"tool:review",
			),
		});

		const hiddenAfter = useAppStore.getState().layoutDocumentsByWorkspace["workspace-two"];
		const allIds = hiddenAfter
			? collectAllGroups(hiddenAfter).flatMap((group) => group.tabs.map((tab) => tab.id))
			: [];
		expect(new Set(allIds).size).toBe(allIds.length);
		const review = hiddenAfter?.right.groups
			.flatMap((group) => group.tabs)
			.find((tab) => tab.kind === "tool" && tab.tool === "review");
		expect(review?.id).not.toBe("tool:review");
		expect(
			useAppStore.getState().layoutAttentionByWorkspace["workspace-one"]?.selectedByGroup[
				active.right.groups[0].id
			],
		).toBe(review?.id);
	});

	test("applying a preset changes one frame and reflows every local workspace view", async () => {
		const local = new MemoryStorage();
		const session = new MemoryStorage();
		session.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session }, endpoint);
		for (const [workspaceId, path] of [
			["workspace", "one.ts"],
			["other", "two.ts"],
		] as const) {
			const document = structuredClone(await ensureWorkspaceLayoutState(workspaceId));
			if (document.center.kind !== "group") throw new Error("missing center group");
			document.center.tabs = [{ kind: "file", id: path, name: path, path }];
			await commitWorkspaceLayout(workspaceId, document);
		}
		const focus = BUILTIN_LAYOUT_PRESETS.find((preset) => preset.id === "focus");
		if (!focus) throw new Error("missing Focus preset");

		applyLayoutPresetLocally(focus);

		const state = useAppStore.getState();
		const first = state.layoutDocumentsByWorkspace.workspace;
		const second = state.layoutDocumentsByWorkspace.other;
		if (!first || !second) throw new Error("missing projected workspace document");
		expect(first.center.id).toBe(second.center.id);
		expect(
			collectAllGroups(first).flatMap((group) =>
				group.tabs.filter((tab) => tab.kind === "file").map((tab) => tab.path),
			),
		).toEqual(["one.ts"]);
		expect(
			collectAllGroups(second).flatMap((group) =>
				group.tabs.filter((tab) => tab.kind === "file").map((tab) => tab.path),
			),
		).toEqual(["two.ts"]);
	});

	test("the Projects side closes and opens in every workspace, unless the side holds more than Projects", async () => {
		const storage = new MemoryStorage();
		setLayoutStateStorageForTests({ local: storage, session: new MemoryStorage() }, endpoint);
		await ensureWorkspaceLayoutState("A");
		await ensureWorkspaceLayoutState("B");
		const leftSides = () =>
			Object.values(useAppStore.getState().layoutDocumentsByWorkspace).map(
				(document) => document.left.visible,
			);
		showProjectsSide(false);
		expect(leftSides()).toEqual([false, false]);
		showProjectsSide(true);
		expect(leftSides()).toEqual([true, true]);

		const frame = useAppStore.getState().workbenchFrame;
		const group = frame?.left.groups[0];
		if (!frame || !group) throw new Error("Missing left group");
		useAppStore.setState({
			workbenchFrame: {
				...frame,
				left: { ...frame.left, groups: [{ ...group, folded: true }] },
			},
		});
		showProjectsSide(true);
		expect(useAppStore.getState().workbenchFrame?.left.groups[0]?.folded).toBe(false);
		useAppStore.setState({
			workbenchFrame: {
				...frame,
				left: {
					...frame.left,
					groups: [{ ...group, tools: [...group.tools, toolTab("artifacts")] }],
				},
			},
		});
		showProjectsSide(false);
		expect(useAppStore.getState().workbenchFrame?.left.visible).toBe(true);
	});

	test("the Projects side stays as it is with a terminal in it, in its own group or beside Projects", async () => {
		const storage = new MemoryStorage();
		setLayoutStateStorageForTests({ local: storage, session: new MemoryStorage() }, endpoint);
		await ensureWorkspaceLayoutState("A");
		const { workbenchFrame: frame, workspaceViewsByWorkspace } = useAppStore.getState();
		const group = frame?.left.groups[0];
		const view = workspaceViewsByWorkspace.A;
		if (!frame || !group || !view) throw new Error("Missing left group");
		const terminal = {
			kind: "terminal" as const,
			id: "terminal:t1",
			name: "Terminal",
			tabKey: "t1",
		};
		const cases: [string, typeof frame.left.groups][] = [
			["terminals", [group, { ...group, id: "terminals", folded: true, tools: [] }]],
			[group.id, [{ ...group, folded: true }]],
		];
		for (const [groupId, groups] of cases) {
			const left = { ...frame.left, visible: true, groups };
			useAppStore.setState({
				workbenchFrame: { ...frame, left },
				workspaceViewsByWorkspace: {
					A: {
						...view,
						groups: { ...view.groups, [groupId]: { tabs: [terminal] } },
					},
				},
			});
			showProjectsSide(false);
			showProjectsSide(true);
			expect(useAppStore.getState().workbenchFrame?.left).toEqual(left);
		}
	});

	test("simultaneous surface identities use independent persisted frames", async () => {
		const local = new MemoryStorage();
		const firstSession = new MemoryStorage();
		firstSession.setItem("thinkrail:layout-surface-id", "surface-a");
		setLayoutStateStorageForTests({ local, session: firstSession }, endpoint);
		const first = await ensureWorkspaceLayoutState("workspace");
		await commitWorkspaceLayout("workspace", resizeSideRegion(first, "left", 0.33));

		resetLayoutStateForTests();
		resetStore();
		const secondSession = new MemoryStorage();
		secondSession.setItem("thinkrail:layout-surface-id", "surface-b");
		setLayoutStateStorageForTests({ local, session: secondSession }, endpoint);

		const second = await ensureWorkspaceLayoutState("workspace");
		expect(second.left.width).toBe(0.18);
		expect(local.getItem(localLayoutStorageKey(endpoint, "surface-a"))).not.toBeNull();
		expect(local.getItem(localLayoutStorageKey(endpoint, "surface-b"))).not.toBeNull();
	});
});
