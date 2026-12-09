import { describe, expect, mock, test } from "bun:test";
import { localKeys } from "@thinkrail/ui/local-keys";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LOCAL_KEY_DEFAULTS } from "../keybindings";
import { type ChoiceKeyEvent, type SettingsChoiceState, useSettingsChoice } from "./SettingsChoice";
import { SettingsPage } from "./SettingsPage";
import { SettingsTabs } from "./SettingsTabs";
import {
	button,
	dom,
	type FakeNode,
	h,
	headlessReact,
	nameOf,
	press,
	resetDom,
	row,
} from "./settingsFakeDom.test";
import { settingsKeyDown } from "./useSettingsKeyboard";

type Tab = "installed" | "discover";

const TABS = [
	{ id: "installed" as const, label: "Installed", count: 3, testId: "tab-installed" },
	{ id: "discover" as const, label: "Discover", testId: "tab-discover" },
];

describe("SettingsTabs markup", () => {
	test("is one walk row holding an underlined tablist, its tabs controlling the one panel", () => {
		const markup = renderToStaticMarkup(
			<SettingsTabs rowId="views" label="Views" tabs={TABS} value="discover" onSelect={() => {}}>
				<p>panel body</p>
			</SettingsTabs>,
		);
		expect(markup).toMatch(/data-setting-row="views"[^>]*tabindex="-1"/);
		expect(markup).toContain('role="tablist"');
		expect(markup).toContain('aria-label="Views"');
		expect(markup).toContain("has-[:focus-visible]:focus-ring-editing");
		const tabs = markup.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
		expect(tabs).toHaveLength(2);
		const [installed, discover] = tabs;
		expect(installed).toContain('aria-selected="false"');
		expect(installed).toContain('tabindex="-1"');
		expect(discover).toContain('aria-selected="true"');
		expect(discover).toContain('tabindex="0"');
		expect(discover).toContain("border-primary");
		const panel = /role="tabpanel" id="([^"]+)" aria-labelledby="([^"]+)"/.exec(markup);
		expect(panel).not.toBeNull();
		expect(installed).toContain(`aria-controls="${panel?.[1]}"`);
		expect(discover).toContain(`id="${panel?.[2]}"`);
		expect(markup).toContain(">3</span>");
		expect(markup).toContain("panel body");
	});
});

const react = headlessReact();

async function mountTabs() {
	const selected: Tab[] = [];
	let state: SettingsChoiceState<Tab, FakeNode> | null = null;
	function Probe({ value }: { value: Tab }) {
		state = useSettingsChoice<Tab, FakeNode>({
			label: "Views",
			options: TABS,
			value,
			onSelect: (id) => selected.push(id),
			itemRole: "tab",
		});
		return null;
	}
	const tablist = h(
		"div",
		{ role: "tablist" },
		...TABS.map((tab, index) =>
			h("button", { role: "tab", "data-name": tab.id, tabindex: index === 0 ? "0" : "-1" }),
		),
	);
	const content = h(
		"div",
		{ "data-settings-content": "" },
		row("views", tablist),
		row("search", button("search.check")),
	);
	const render = react.mount();
	resetDom();
	await render(<Probe value="installed" />);
	const current = () => {
		if (!state) throw new Error("not rendered");
		return state;
	};
	const tab = (id: Tab) => {
		const found = tablist.children.find((each) => nameOf(each) === id);
		if (!found) throw new Error(`no ${id}`);
		return found;
	};
	const walkKeys = localKeys(null, "settings", LOCAL_KEY_DEFAULTS.settings);
	return {
		selected,
		content,
		host: (value: Tab) => render(<Probe value={value} />),
		key: async (from: Tab, key: ReturnType<typeof press>) => {
			let prevented = false;
			const event: ChoiceKeyEvent<FakeNode> = {
				defaultPrevented: false,
				nativeEvent: key,
				target: tab(from),
				currentTarget: tablist,
				preventDefault: () => {
					prevented = true;
				},
			};
			await act(async () => current().onKeyDown(event));
			return prevented;
		},
		walk: (target: FakeNode, key: ReturnType<typeof press>) =>
			settingsKeyDown({ defaultPrevented: false, nativeEvent: key }, content, target, walkKeys, {
				toNav: () => {},
			}),
		tab,
	};
}

describe("SettingsTabs keys", () => {
	test("Enter on the row enters the selected tab; ←/→ move and select at once; Esc returns to the row; ↓ leaves", async () => {
		const tabs = await mountTabs();
		const views = tabs.content.querySelector('[data-setting-row="views"]');
		if (!views) throw new Error("no row");
		expect(tabs.walk(views, press("Enter"))).toBe(true);
		expect(nameOf(dom.focused)).toBe("installed");
		expect(await tabs.key("installed", press("ArrowRight"))).toBe(true);
		expect(tabs.selected).toEqual(["discover"]);
		expect(nameOf(dom.focused)).toBe("discover");
		await tabs.host("discover");
		expect(await tabs.key("discover", press("ArrowRight"))).toBe(false);
		expect(tabs.walk(tabs.tab("discover"), press("Escape"))).toBe(true);
		expect(nameOf(dom.focused)).toBe("views");
		expect(tabs.walk(tabs.tab("discover"), press("ArrowDown"))).toBe(true);
		expect(nameOf(dom.focused)).toBe("search");
	});

	test("Enter on a tab applies it and returns to the row", async () => {
		const tabs = await mountTabs();
		expect(await tabs.key("discover", press("Enter"))).toBe(true);
		expect(tabs.selected).toEqual(["discover"]);
		expect(nameOf(dom.focused)).toBe("views");
	});
});

describe("SettingsPage back", () => {
	test("renders a back row first, a walk row of its own marked as the page's way back", () => {
		const markup = renderToStaticMarkup(
			<SettingsPage title="Palette" back={{ label: "Extensions", onBack: () => {} }}>
				<p>body</p>
			</SettingsPage>,
		);
		expect(markup.indexOf('data-setting-back=""')).toBeLessThan(markup.indexOf("<h2"));
		expect(markup).toMatch(/<button[^>]*data-setting-row="settings-back"[^>]*data-setting-back=""/);
		expect(markup).toContain("Extensions");
	});

	test("a header action is a walk row beside the title", () => {
		const markup = renderToStaticMarkup(
			<SettingsPage
				title="Extensions"
				action={{ rowId: "add", control: <button type="button">Add</button> }}
			>
				<p>body</p>
			</SettingsPage>,
		);
		expect(markup).toMatch(/<header[^>]*>.*data-setting-row="add".*<\/header>/);
	});

	test("Esc on a row presses the back row before it goes to the section list", () => {
		resetDom();
		const back = h("button", {
			"data-setting-row": "settings-back",
			"data-setting-back": "",
			"data-name": "back",
			tabindex: "-1",
		});
		const onBack = mock(() => {});
		back.onClick = onBack;
		const content = h(
			"div",
			{ "data-settings-content": "" },
			back,
			row("switch", button("switch.reset")),
		);
		const toNav = mock(() => {});
		const target = content.querySelector('[data-setting-row="switch"]');
		if (!target) throw new Error("no row");
		const keys = localKeys(null, "settings", LOCAL_KEY_DEFAULTS.settings);
		expect(
			settingsKeyDown(
				{ defaultPrevented: false, nativeEvent: press("Escape") },
				content,
				target,
				keys,
				{
					toNav,
				},
			),
		).toBe(true);
		expect(onBack).toHaveBeenCalledTimes(1);
		expect(toNav).not.toHaveBeenCalled();
		const plain = h("div", { "data-settings-content": "" }, row("only", button("only.open")));
		const only = plain.querySelector('[data-setting-row="only"]');
		if (!only) throw new Error("no row");
		settingsKeyDown({ defaultPrevented: false, nativeEvent: press("Escape") }, plain, only, keys, {
			toNav,
		});
		expect(toNav).toHaveBeenCalledTimes(1);
	});
});
