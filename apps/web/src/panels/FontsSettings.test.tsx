import { afterEach, expect, spyOn, test } from "bun:test";
import {
	type AppConfigUpdate,
	DEFAULT_CONFIG,
	INTERFACE_FONT_SCALE_PROTOCOL_VERSION,
	TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
} from "@thinkrail/contracts";
import { act, type ComponentProps, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsNumberField, SettingsRow } from "@/settingsKit";
import { useAppStore } from "@/store";
import * as transport from "@/transport";
import { findProps, headlessReact } from "../settingsKit/settingsFakeDom.test";
import { FontPreview, InterfaceSizeRow, TerminalSizeRow } from "./FontsSettings";

type RowProps = ComponentProps<typeof SettingsRow>;
type FieldProps = ComponentProps<typeof SettingsNumberField>;

const react = headlessReact();
const serverState = useAppStore.getInitialState();
const savedServer = { ...serverState };
const savedClient = { ...useAppStore.getState() };

let restoreTransport = () => {};

afterEach(async () => {
	restoreTransport();
	Object.assign(serverState, savedServer);
	await act(async () => useAppStore.setState(savedClient, true));
});

function tag(html: string, testId: string): string {
	return html.match(new RegExp(`<[a-z]+[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";
}

function renderRow(patch: Partial<typeof serverState>): string {
	Object.assign(serverState, patch);
	return renderToStaticMarkup(<TerminalSizeRow />);
}

async function mountRow(patch: Partial<typeof serverState>) {
	await act(async () => useAppStore.setState(patch));
	let rendered: ReactNode = null;
	function Probe() {
		rendered = TerminalSizeRow();
		return null;
	}
	await react.mount()(<Probe />);
	const row = findProps<RowProps>(rendered, (props) => "control" in props);
	const control = row?.control;
	if (!row?.reset || !isValidElement<FieldProps>(control)) throw new Error("no row");
	return { reset: row.reset, field: control.props };
}

function captureSaves(): AppConfigUpdate[] {
	const sent: AppConfigUpdate[] = [];
	const request = (_method: string, params: { config: AppConfigUpdate }) => {
		sent.push(params.config);
		return Promise.resolve(DEFAULT_CONFIG);
	};
	const spy = spyOn(transport, "getTransport").mockReturnValue({ request } as never);
	restoreTransport = () => spy.mockRestore();
	return sent;
}

test("the terminal size row is hidden from a host that does not store it", () => {
	expect(renderRow({ protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION - 1 })).toBe("");
	expect(renderRow({ protocolVersion: null })).toBe("");
});

const renderInterfaceSizeRow = (patch: Partial<typeof serverState>) => {
	Object.assign(serverState, patch);
	return renderToStaticMarkup(<InterfaceSizeRow />);
};

test("the interface size row is hidden from a host that does not store the scale", () => {
	expect(
		renderInterfaceSizeRow({ protocolVersion: INTERFACE_FONT_SCALE_PROTOCOL_VERSION - 1 }),
	).toBe("");
	expect(renderInterfaceSizeRow({ protocolVersion: null })).toBe("");
});

test("the interface size row takes a whole percent and resets only when changed", () => {
	const html = renderInterfaceSizeRow({
		protocolVersion: INTERFACE_FONT_SCALE_PROTOCOL_VERSION,
		interfaceFontScale: 110,
	});
	const input = tag(html, "font-interface-size-input");
	expect(input).toContain('value="110"');
	expect(input).toContain('inputMode="numeric"');
	expect(input).toContain('aria-label="Interface text size in percent"');
	expect(html).toContain(">%<");
	expect(tag(html, "settings-reset-interface-font-size")).toContain("data-setting-reset");

	const atDefault = renderInterfaceSizeRow({ interfaceFontScale: 100 });
	expect(tag(atDefault, "font-interface-size-input")).toContain('value="100"');
	expect(atDefault).not.toContain('data-testid="settings-reset-interface-font-size"');
});

test("an empty terminal size shows the code size it follows and offers no reset", () => {
	const html = renderRow({
		protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
		codeFontSize: 15,
		terminalFontSize: null,
	});
	expect(html).toContain('data-setting-id="terminal-font-size"');
	expect(html).toContain("Terminal size");
	expect(html).toContain("Leave empty to use the code size.");
	const input = tag(html, "font-terminal-size-input");
	expect(input).toContain('value=""');
	expect(input).toContain('placeholder="15"');
	expect(input).toContain('aria-label="Terminal size in pixels"');
	expect(html).not.toContain('data-testid="settings-reset-terminal-font-size"');
});

test("a terminal size of its own is shown with a reset", () => {
	const html = renderRow({
		protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
		codeFontSize: 15,
		terminalFontSize: 18,
	});
	expect(tag(html, "font-terminal-size-input")).toContain('value="18"');
	expect(tag(html, "settings-reset-terminal-font-size")).toContain("data-setting-reset");
});

test("a number saves the terminal's own size, and clearing the field or Reset saves null", async () => {
	const sent = captureSaves();
	const following = await mountRow({
		protocolVersion: TERMINAL_FONT_SIZE_PROTOCOL_VERSION,
		codeFontSize: 15,
		terminalFontSize: null,
	});
	expect(following.field).toMatchObject({ value: null, placeholder: "15", min: 10, max: 24 });
	expect(following.reset.changed).toBe(false);
	await following.field.onCommit(18);
	await following.field.onClear?.();

	const own = await mountRow({ terminalFontSize: 18 });
	expect(own.field.value).toBe(18);
	expect(own.reset.changed).toBe(true);
	own.reset.onReset();
	await Promise.resolve();
	expect(sent).toEqual([
		{ terminalFontSize: 18 },
		{ terminalFontSize: null },
		{ terminalFontSize: null },
	]);
});

test("the preview labels the terminal sample with the size it renders at", () => {
	const following = renderToStaticMarkup(<FontPreview codeFontSize={15} terminalFontSize={null} />);
	expect(following).toContain("Editor and diffs · 13 px");
	expect(following).toContain("Terminal · 15 px");
	expect(following).toMatch(/<pre class="tr-code-terminal /);
	const own = renderToStaticMarkup(<FontPreview codeFontSize={15} terminalFontSize={18} />);
	expect(own).toContain("Editor and diffs · 13 px");
	expect(own).toContain("Terminal · 18 px");
});
