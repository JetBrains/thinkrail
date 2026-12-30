import { beforeEach, describe, expect, mock, test } from "bun:test";
import { EXTENSION_QUERY_PROTOCOL_VERSION, type ExtensionCatalogEntry } from "@thinkrail/contracts";
import type { PanelDeclaration, PanelHost, PanelProps } from "@thinkrail/extension-api/web";
import type { ReactNode } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import type { RegisteredPanel } from "../extensions";
import { layoutResourceIdentity } from "../lib";
import { selectPanelViewState, useAppStore } from "../store";
import {
	ExtensionPanelFrame,
	type ExtensionPanelGate,
	ExtensionPanelPlaceholder,
	type ExtensionPanelPlaceholderKind,
	extensionPanelState,
	GatedExtensionPanel,
} from "./ExtensionPanelBody";
import { type ExtensionCatalogRead, readExtensionCatalog } from "./extensionPanelHost";
import type { LayoutExtensionTab } from "./layout";

function FakePanel({ host, params }: PanelProps) {
	return (
		<output data-workspace={host.scope.workspaceId} data-api={host.hostApiVersion}>
			{params.view}
		</output>
	);
}

const declaration: PanelDeclaration = {
	title: "common.retry",
	icon: () => null,
	scopes: ["project"],
	load: async () => ({ default: FakePanel }),
};
const panel: RegisteredPanel = { extension: "insights", panel: "sessions", declaration };
const entry: ExtensionCatalogEntry = {
	name: "insights",
	title: "Insights",
	enabled: true,
	tools: [],
	hasChildExtensions: false,
	apiVersion: 2,
};

function state(
	overrides: Partial<{
		panel: RegisteredPanel | undefined;
		protocolVersion: number | null;
		disabled: readonly string[];
		catalog: ExtensionCatalogRead;
	}> = {},
) {
	return extensionPanelState({
		panel,
		protocolVersion: EXTENSION_QUERY_PROTOCOL_VERSION,
		disabled: [],
		catalog: [entry],
		...overrides,
	});
}

describe("extension panel state", () => {
	test("a panel registered here, served by the host and switched on is ready with its catalog entry", () => {
		expect(state()).toEqual({ kind: "ready", panel, entry });
	});

	test("a panel this build lacks is missing whatever the host says", () => {
		expect(state({ panel: undefined, protocolVersion: null, catalog: "loading" }).kind).toBe(
			"missing",
		);
	});

	test("a host older than extension queries is unsupported; one not yet welcomed is loading", () => {
		expect(state({ protocolVersion: EXTENSION_QUERY_PROTOCOL_VERSION - 1 }).kind).toBe(
			"unsupported",
		);
		expect(state({ protocolVersion: null }).kind).toBe("loading");
	});

	test("a switched-off extension is disabled before its catalog is read", () => {
		expect(state({ disabled: ["insights"], catalog: "loading" }).kind).toBe("disabled");
		expect(state({ disabled: ["other"] }).kind).toBe("ready");
	});

	test("an installed panel reads the row that supplied its web half, not a failed one of the same name", () => {
		const row = { ...entry, kind: "installed" as const, web: { url: "/reports.js" } };
		const { web: _web, apiVersion: _version, ...failed } = row;
		const installed = { ...panel, generation: 1 };
		const catalog = [{ ...failed, state: "failed" as const }, row];
		expect(state({ panel: installed, catalog })).toMatchObject({ kind: "ready", entry: row });
		expect(state({ panel: installed, catalog: catalog.slice(0, 1) }).kind).toBe("missing");
	});

	test("the catalog read decides loading, failure, and an extension the host lacks", () => {
		expect(state({ catalog: "loading" }).kind).toBe("loading");
		expect(state({ catalog: "failed" }).kind).toBe("failed");
		expect(state({ catalog: [{ ...entry, name: "other" }] }).kind).toBe("missing");
	});
});

describe("extension panel placeholders", () => {
	test.each<[ExtensionPanelPlaceholderKind, string]>([
		["unsupported", "This host doesn't serve extension panels yet"],
		["missing", "This panel isn't available in this version of ThinkRail."],
		["disabled", "This extension is turned off."],
		["failed", "Couldn't load the extensions from this host."],
	])("%s says why the panel is not shown", (kind, text) => {
		const html = renderToStaticMarkup(
			<ExtensionPanelPlaceholder kind={kind} onOpenSettings={() => {}} onRetry={() => {}} />,
		).replaceAll("&#x27;", "'");
		expect(html).toContain(`data-testid="extension-panel-${kind}"`);
		expect(html).toContain(text);
		expect(html.includes("Open Settings")).toBe(kind === "disabled");
		expect(html.includes("Retry")).toBe(kind === "failed");
	});
});

describe("loaded extension panel", () => {
	test("lazy-loads the declared component once and hands it the host and the tab's params", async () => {
		const load = mock(async () => ({ default: FakePanel }));
		const lazyDeclaration: PanelDeclaration = { ...declaration, load };
		const host: PanelHost = {
			query: async () => null,
			openChat: () => {},
			openPanel: () => {},
			renderToolCall: () => null,
			openFile: () => {},
			scope: { workspaceId: "w1", projectId: "p1" },
			hostProtocol: EXTENSION_QUERY_PROTOCOL_VERSION,
			hostApiVersion: 2,
		};
		const render = async () => {
			const stream = await renderToReadableStream(
				<ExtensionPanelFrame
					declaration={lazyDeclaration}
					host={host}
					params={{ view: "table" }}
					resetKeys={["w1", "tab"]}
				/>,
			);
			await stream.allReady;
			return new Response(stream).text();
		};

		const html = await render();
		await render();

		expect(html).toContain('data-testid="extension-panel"');
		expect(html).toContain('data-workspace="w1"');
		expect(html).toContain('data-api="2"');
		expect(html).toContain(">table</output>");
		expect(load).toHaveBeenCalledTimes(1);
	});
});

describe("a tab's panel", () => {
	const GENERATION = 901;
	let lastHost: PanelHost | null = null;
	function TabPanel({ host, params }: PanelProps) {
		lastHost = host;
		return <output data-view={JSON.stringify(host.viewState ?? null)}>{params.sessionId}</output>;
	}
	const tabDeclaration: PanelDeclaration = {
		title: "common.retry",
		icon: () => null,
		scopes: ["session"],
		load: async () => ({ default: TabPanel }),
	};
	const tabPanel: RegisteredPanel = {
		extension: "insights",
		panel: "analysis",
		declaration: tabDeclaration,
	};
	const placedTab: LayoutExtensionTab = {
		kind: "extension",
		id: "tab-s1",
		name: "",
		extension: "insights",
		panel: "analysis",
		titleKey: "common.retry",
		params: { sessionId: "s1" },
	};
	const tabKey = layoutResourceIdentity(placedTab);
	const gate = (overrides: Partial<ExtensionPanelGate> = {}): ExtensionPanelGate => ({
		state: { kind: "ready", panel: tabPanel, entry },
		projectId: "p1",
		protocolVersion: EXTENSION_QUERY_PROTOCOL_VERSION,
		retry: () => {},
		...overrides,
	});
	const body = (bodyGate: ExtensionPanelGate) => (
		<GatedExtensionPanel
			workspaceId="w1"
			gate={bodyGate}
			params={{ sessionId: "s1" }}
			viewKey={tabKey}
			resetKeys={["w1", "tab"]}
		/>
	);

	async function html(node: ReactNode): Promise<string> {
		const stream = await renderToReadableStream(node);
		await stream.allReady;
		return new Response(stream).text();
	}

	const viewAttr = (value: unknown) =>
		`data-view="${JSON.stringify(value).replaceAll('"', "&quot;")}"`;

	beforeEach(async () => {
		lastHost = null;
		await readExtensionCatalog(GENERATION, async () => [entry]);
		useAppStore.setState({
			protocolVersion: EXTENSION_QUERY_PROTOCOL_VERSION,
			connectionGeneration: GENERATION,
			disabledExtensions: [],
			removedWorkspaceIds: {},
			panelViewStatesByWorkspace: {},
			layoutDocumentsByWorkspace: {
				w1: {
					version: 2,
					center: { kind: "group", id: "center", tabs: [placedTab] },
					left: { visible: false, width: 0.2, groups: [] },
					right: { visible: false, width: 0.2, groups: [] },
					bottom: { visible: false, height: 0.3, alignment: "center", groups: [] },
					toolRestoreTargets: {},
				},
			},
		});
	});

	test("renders the panel once it is ready, else the loading and failure placeholders", async () => {
		expect(await html(body(gate()))).toContain(">s1</output>");
		expect(await html(body(gate({ state: { kind: "loading" } })))).toContain(
			'data-testid="extension-panel-loading"',
		);
		expect(await html(body(gate({ state: { kind: "failed" } })))).toContain(
			'data-testid="extension-panel-failed"',
		);
	});

	test("finds the view state it saved when it mounts again", async () => {
		expect(await html(body(gate()))).toContain(viewAttr(null));
		expect(lastHost?.viewState).toBeUndefined();
		lastHost?.saveViewState?.({ section: "files", scroll: 120 });

		expect(await html(body(gate()))).toContain(viewAttr({ section: "files", scroll: 120 }));
		expect(selectPanelViewState(useAppStore.getState(), "w1", tabKey)).toEqual({
			section: "files",
			scroll: 120,
		});
	});
});
