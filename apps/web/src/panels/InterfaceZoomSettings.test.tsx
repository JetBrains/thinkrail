import { expect, test } from "bun:test";
import type {
	NativePageZoomAction,
	NativePageZoomBridge,
	NativePageZoomRequestSource,
} from "@thinkrail/contracts";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsRow } from "@/settingsKit";
import { findProps } from "../settingsKit/settingsFakeDom.test";
import { InterfaceZoomGroup, InterfaceZoomRow } from "./InterfaceZoomSettings";

type Request = [NativePageZoomAction, NativePageZoomRequestSource | undefined];
type Clickable = { "data-testid"?: string; onClick?: (event: unknown) => void };

function bridge(zoom: number | null, requests: Request[] = []): NativePageZoomBridge {
	return {
		request: (action, source) => {
			requests.push([action, source]);
		},
		current: () => zoom,
		subscribe: () => () => {},
	};
}

function render(value: NativePageZoomBridge | null): string {
	return renderToStaticMarkup(
		<TooltipProvider>
			<InterfaceZoomGroup bridge={value} />
		</TooltipProvider>,
	);
}

function tag(html: string, testId: string): string {
	return html.match(new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";
}

function value(html: string): string {
	return html.match(/data-testid="interface-zoom-value"[^>]*>([^<]*)</)?.[1] ?? "";
}

function rowProps(value: NativePageZoomBridge): ComponentProps<typeof SettingsRow> {
	let rendered: ReactNode = null;
	function Probe() {
		rendered = InterfaceZoomRow({ bridge: value });
		return null;
	}
	renderToStaticMarkup(<Probe />);
	const row = findProps<ComponentProps<typeof SettingsRow>>(
		rendered,
		(props) => "control" in props,
	);
	if (!row) throw new Error("no row");
	return row;
}

function press(node: ReactNode, testId: string): void {
	const button = findProps<Clickable>(node, (props) => props["data-testid"] === testId);
	if (!button?.onClick) throw new Error(`no ${testId}`);
	button.onClick({ currentTarget: { closest: () => null } });
}

test("a browser without the desktop page zoom bridge gets no Zoom group", () => {
	expect(render(null)).toBe("");
});

test("the row shows the native zoom rounded to a whole percent, as a device-scoped catalog row", () => {
	const html = render(bridge(0.873));
	expect(html).toContain('data-setting-id="interface-zoom"');
	expect(html).toContain("Interface zoom");
	expect(html).toContain('data-scope="device"');
	expect(html).toContain("Only this desktop app. Browsers have their own zoom.");
	expect(html).toContain("Remembered between launches.");
	expect(html.match(/<kbd/g)?.length).toBeGreaterThanOrEqual(6);
	expect(value(html)).toBe("87%");
	expect(tag(html, "interface-zoom-value")).toContain("tabular-nums");
	expect(value(render(bridge(1.25)))).toBe("125%");
	expect(value(render(bridge(0.5)))).toBe("50%");
});

test("Reset is disabled at 100% and enabled anywhere else", () => {
	const reset = (zoom: number) => tag(render(bridge(zoom)), "interface-zoom-reset");
	expect(reset(1)).toContain(' disabled=""');
	expect(reset(1.0004)).toContain(' disabled=""');
	expect(reset(0.9)).not.toContain(' disabled=""');
	expect(reset(0.9)).toContain('data-setting-reset=""');
});

test("the buttons step and reset the native zoom as the settings source", () => {
	const requests: Request[] = [];
	const row = rowProps(bridge(0.9, requests));
	press(row.control, "interface-zoom-out");
	press(row.control, "interface-zoom-in");
	press(row.sides, "interface-zoom-reset");
	expect(requests).toEqual([
		["out", "settings"],
		["in", "settings"],
		["reset", "settings"],
	]);
});

test("nothing renders until the bridge has reported a zoom", () => {
	let rendered: ReactNode = "unset";
	function Probe() {
		rendered = InterfaceZoomRow({ bridge: bridge(null) });
		return null;
	}
	renderToStaticMarkup(<Probe />);
	expect(rendered).toBeNull();
});
