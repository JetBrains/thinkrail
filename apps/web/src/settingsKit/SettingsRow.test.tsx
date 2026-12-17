import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsRow } from "./SettingsRow";
import {
	control,
	dom,
	type FakeNode,
	findProps,
	h,
	named,
	reset,
	resetDom,
	row,
} from "./settingsFakeDom.test";

const render = (changed: boolean | null) =>
	renderToStaticMarkup(
		<SettingsRow
			settingId="chat-line-width"
			label="Chat line width"
			description="Maximum characters per line in chat."
			control={<input aria-label="width" tabIndex={0} />}
			reset={changed === null ? undefined : { changed, onReset: () => {} }}
		/>,
	);

test("a row is a focusable, labelled group that carries its walk and jump markup and a control slot", () => {
	const markup = render(false);
	const row = markup.match(/<fieldset[^>]*>/)?.[0] ?? "";
	expect(row).toContain('data-setting-row="chat-line-width"');
	expect(row).toContain('tabindex="-1"');
	expect(row).toContain("aria-labelledby=");
	expect(row).toContain("aria-describedby=");
	expect(row).toContain("focus-visible:focus-ring-row");
	expect(markup).toContain('data-setting-row="chat-line-width"');
	expect(markup).toContain('data-setting-id="chat-line-width"');
	expect(markup).toContain("data-setting-control");
	expect(markup).toContain("Maximum characters per line in chat.");
});

test("an unchanged row shows neither Changed nor Reset", () => {
	for (const markup of [render(false), render(null)]) {
		expect(markup).not.toContain("Changed");
		expect(markup).not.toContain("data-setting-reset");
		expect(markup).not.toContain("data-changed");
	}
});

test("a changed row shows a visible Changed tag and a tabbable Reset button", () => {
	const markup = render(true);
	expect(markup).toContain("Changed");
	expect(markup).toContain('data-changed="true"');
	const reset = markup.match(/<button[^>]*data-setting-reset[^>]*>/)?.[0] ?? "";
	expect(reset).toContain('tabindex="0"');
	expect(reset).toContain('aria-label="Reset Chat line width to default"');
	expect(reset).toContain('data-testid="settings-reset-chat-line-width"');
	expect(markup).toMatch(/data-setting-reset[^>]*>.*Reset<\/button>/);
});

test("a reserving row keeps Reset's width while unchanged, hidden, disabled and out of the walk", () => {
	const reserved = (changed: boolean) =>
		renderToStaticMarkup(
			<SettingsRow
				settingId="density"
				label="Interface density"
				control={<input aria-label="density" tabIndex={0} />}
				reset={{ changed, onReset: () => {}, reserve: true }}
			/>,
		);
	const unchanged = reserved(false);
	expect(unchanged).toMatch(/<span aria-hidden="true" class="invisible"><button[^>]*disabled=""/);
	expect(unchanged).not.toContain("data-setting-reset");
	expect(unchanged).not.toContain("settings-reset-density");
	expect(unchanged).not.toContain("Changed");
	const changed = reserved(true);
	expect(changed).not.toContain('class="invisible"');
	expect(changed).toContain('data-testid="settings-reset-density"');
});

test("a row id other than the setting id names the walk row", () => {
	const markup = renderToStaticMarkup(
		<SettingsRow rowId="status" label="Status" control={<span>ok</span>} />,
	);
	expect(markup).toContain('data-setting-row="status"');
	expect(markup).not.toContain("data-setting-id");
});

test("a stacked or card row puts its control under the label, with Reset beside the label", () => {
	for (const layout of ["stacked", "card"] as const) {
		const markup = renderToStaticMarkup(
			<SettingsRow
				settingId="interface-language"
				label="Interface language"
				layout={layout}
				reset={{ changed: true, onReset: () => {} }}
				control={<div role="listbox" aria-label="Languages" />}
			/>,
		);
		expect(markup).toContain('data-setting-row="interface-language"');
		expect(markup).toContain("flex-col");
		expect(markup).toMatch(
			/Reset<\/button><\/div><div data-setting-control=""[^>]*><div role="listbox"/,
		);
		expect(markup.includes("rounded-md")).toBe(layout === "card");
	}
});

interface ResetProps {
	onClick?: (event: { currentTarget: FakeNode }) => void;
	"data-setting-reset"?: string;
}

test("Reset moves focus to the row before it resets, so focus survives the button unmounting", () => {
	let rendered: ReactNode = null;
	function Probe() {
		rendered = SettingsRow({
			settingId: "chat-line-width",
			label: "Chat line width",
			control: null,
			reset: { changed: true, onReset: () => dom.log.push("reset") },
		});
		return null;
	}
	renderToStaticMarkup(<Probe />);
	const page = h(
		"div",
		{},
		row("chat-line-width", control(h("input", { "data-name": "width" })), reset("reset")),
	);
	resetDom();
	const button = findProps<ResetProps>(rendered, (props) => props["data-setting-reset"] === "");
	button?.onClick?.({ currentTarget: named(page, "reset") });
	expect(dom.log).toEqual(["focus chat-line-width", "reset"]);
});
