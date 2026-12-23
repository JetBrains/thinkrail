import { afterAll, beforeAll, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
	effectiveDetailExpanded,
	expandFolds,
	type FoldChangeProvenance,
	FoldGeometryProvider,
	StepDetailsProvider,
	useDetailFold,
	useFold,
} from "./foldState";

type ReactGlobals = { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined; window?: unknown };
const globals = globalThis as ReactGlobals;
const saved = { act: globals.IS_REACT_ACT_ENVIRONMENT, window: globals.window };

beforeAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals.window = {
		event: undefined,
		HTMLIFrameElement: class {},
		document: { activeElement: null },
	};
});
afterAll(() => {
	globals.IS_REACT_ACT_ENVIRONMENT = saved.act;
	globals.window = saved.window;
});

function headlessRoot() {
	const noop = () => {};
	return createRoot({
		nodeType: 1,
		nodeName: "DIV",
		tagName: "DIV",
		namespaceURI: "http://www.w3.org/1999/xhtml",
		textContent: "",
		addEventListener: noop,
		removeEventListener: noop,
		ownerDocument: { nodeType: 9, addEventListener: noop, removeEventListener: noop },
	} as unknown as Element);
}

test("expanding folds opens a mounted fold and one that mounts later", async () => {
	const seen: Record<string, boolean> = {};
	function Fold({ id }: { id: string }) {
		const [expanded] = useFold(id);
		seen[id] = expanded;
		return null;
	}
	const root = headlessRoot();
	await act(async () => root.render(<Fold id="fold-test:mounted" />));
	expect(seen["fold-test:mounted"]).toBe(false);

	await act(async () => expandFolds(["fold-test:mounted", "fold-test:later"]));
	expect(seen["fold-test:mounted"]).toBe(true);

	await act(async () =>
		root.render(
			<>
				<Fold id="fold-test:mounted" />
				<Fold id="fold-test:later" />
			</>,
		),
	);
	expect(seen["fold-test:later"]).toBe(true);
	await act(async () => root.unmount());
});

test("detail folds follow the step-details default while keeping their own fallback", async () => {
	const seen: Record<string, boolean> = {};
	function Fold({ id, fallback }: { id: string; fallback?: boolean }) {
		const [expanded] = useDetailFold(id, fallback);
		seen[id] = expanded;
		return null;
	}
	const root = headlessRoot();
	await act(async () =>
		root.render(
			<StepDetailsProvider defaultExpanded={false}>
				<Fold id="fold-test:detail-off" />
				<Fold id="fold-test:detail-fallback" fallback />
			</StepDetailsProvider>,
		),
	);
	expect(seen["fold-test:detail-off"]).toBe(false);
	expect(seen["fold-test:detail-fallback"]).toBe(true);

	await act(async () =>
		root.render(
			<StepDetailsProvider defaultExpanded>
				<Fold id="fold-test:detail-on" />
			</StepDetailsProvider>,
		),
	);
	expect(seen["fold-test:detail-on"]).toBe(true);
	await act(async () => root.unmount());
});

test("the effective detail state trusts a manual collapse over the default", async () => {
	expect(effectiveDetailExpanded("fold-test:effective-off", false)).toBe(false);
	expect(effectiveDetailExpanded("fold-test:effective-on", true)).toBe(true);
	expect(effectiveDetailExpanded("fold-test:effective-fallback", false, true)).toBe(true);
	let toggle: (() => void) | undefined;
	function Fold() {
		const [, toggleFold] = useDetailFold("fold-test:effective-manual");
		toggle = () => toggleFold();
		return null;
	}
	const root = headlessRoot();
	await act(async () =>
		root.render(
			<StepDetailsProvider defaultExpanded>
				<Fold />
			</StepDetailsProvider>,
		),
	);
	expect(effectiveDetailExpanded("fold-test:effective-manual", true)).toBe(true);
	await act(async () => toggle?.());
	expect(effectiveDetailExpanded("fold-test:effective-manual", true)).toBe(false);
	await act(async () => root.unmount());
});

test("status-driven fallback changes still anchor after a detail-default batch", async () => {
	type ReactGlobals = { window?: unknown; document?: unknown };
	const globals = globalThis as ReactGlobals;
	const savedDom = { window: globals.window, document: globals.document };
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	globals.window = dom.window;
	globals.document = dom.document;
	const container = dom.document.createElement("div");
	dom.document.body.appendChild(container);
	const root = createRoot(container);
	const seen: FoldChangeProvenance[] = [];
	function Fold({ id, fallback }: { id: string; fallback?: boolean }) {
		const [, , anchorRef] = useDetailFold(id, fallback);
		return <div ref={anchorRef} />;
	}
	const view = (defaultExpanded: boolean, fallback: boolean) => (
		<FoldGeometryProvider
			onBeforeChange={(_resolve, provenance) => {
				seen.push(provenance ?? "automatic");
				return () => {};
			}}
		>
			<StepDetailsProvider defaultExpanded={defaultExpanded}>
				<Fold id="fold-test:batch-a" />
				<Fold id="fold-test:batch-b" fallback={fallback} />
			</StepDetailsProvider>
		</FoldGeometryProvider>
	);
	try {
		await act(async () => root.render(view(true, false)));
		expect(seen).toEqual([]);
		await act(async () => root.render(view(false, false)));
		expect(seen).toEqual(["detailDefault"]);
		await act(async () => root.render(view(false, true)));
		expect(seen).toEqual(["detailDefault", "automatic"]);
		await act(async () => root.unmount());
	} finally {
		globals.window = savedDom.window;
		globals.document = savedDom.document;
	}
});
