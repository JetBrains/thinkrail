import { describe, expect, it } from "bun:test";
import type { ToolRenderProps } from "@thinkrail/extension-api/web";
import { applyLocale, currentTranslator } from "@thinkrail/locales/react";
import {
	DefaultToolRenderer,
	getToolChrome,
	getToolFrame,
	getToolRenderer,
	getToolSummary,
	getToolWidth,
	isDockedTool,
	registerToolRenderer,
	registerToolRendererPrefix,
	removeInstalledToolRenderers,
	resolveProminence,
	setInstalledToolRenderers,
} from "./toolRegistry";

const props = (args: Record<string, unknown>): ToolRenderProps => ({
	toolCallId: "tc1",
	toolName: "x",
	args,
	result: undefined,
	status: "running",
	streaming: false,
});

describe("toolRegistry summaries", () => {
	it("returns '' for a tool registered without a summary (collapsed header is just the name)", () => {
		registerToolRenderer("no-summary-tool", () => null);
		expect(getToolSummary(currentTranslator(), "no-summary-tool", props({ command: "ls" }))).toBe(
			"",
		);
	});

	it("returns '' for an unregistered tool", () => {
		expect(getToolSummary(currentTranslator(), "never-registered", props({}))).toBe("");
	});

	it("invokes the registered summary with the render props", () => {
		registerToolRenderer("summary-tool", () => null, {
			summary: ({ args }) => `ran ${String(args.command)}`,
		});
		expect(getToolSummary(currentTranslator(), "summary-tool", props({ command: "echo hi" }))).toBe(
			"ran echo hi",
		);
	});

	it("still resolves the renderer (falls back to the default for unknown tools)", () => {
		const renderer = () => null;
		registerToolRenderer("with-renderer", renderer);
		expect(getToolRenderer("with-renderer")).toBe(renderer);
		expect(typeof getToolRenderer("totally-unknown")).toBe("function");
	});
});

describe("toolRegistry chrome", () => {
	it("defaults to 'card' (the collapsible frame)", () => {
		registerToolRenderer("card-tool", () => null);
		expect(getToolChrome("card-tool")).toBe("card");
		expect(getToolChrome("never-registered-chrome")).toBe("card");
	});

	it("honors a registered 'bare' chrome (renderer owns its frame)", () => {
		registerToolRenderer("bare-chrome-tool", () => null, { chrome: "bare" });
		expect(getToolChrome("bare-chrome-tool")).toBe("bare");
	});
});

describe("toolRegistry frame", () => {
	it("frames a card tool as a card unless a built-in registration asks for the frameless row", () => {
		registerToolRenderer("framed-tool", () => null);
		registerToolRenderer("row-tool", () => null, { prominence: "primary", frame: "row" });
		expect(getToolFrame("framed-tool")).toBe("card");
		expect(getToolFrame("never-registered-frame")).toBe("card");
		expect(getToolFrame("row-tool")).toBe("row");
	});
});

describe("toolRegistry width", () => {
	it("keeps a renderer in the chat column unless it opts into content width", () => {
		registerToolRenderer("column-tool", () => null);
		registerToolRenderer("content-tool", () => null, { width: "content" });
		expect(getToolWidth("column-tool")).toBe("column");
		expect(getToolWidth("never-registered-width")).toBe("column");
		expect(getToolWidth("content-tool")).toBe("content");
	});
});

describe("toolRegistry dock", () => {
	it("docks only an interactive tool that opted in", () => {
		registerToolRenderer("docked-tool", () => null, { interactive: true, dock: true });
		registerToolRenderer("inline-interactive-tool", () => null, { interactive: true });
		registerToolRenderer("dock-without-interaction", () => null, { dock: true });
		expect(isDockedTool("docked-tool")).toBe(true);
		expect(isDockedTool("inline-interactive-tool")).toBe(false);
		expect(isDockedTool("dock-without-interaction")).toBe(false);
		expect(isDockedTool("never-registered-dock")).toBe(false);
	});
});

describe("resolveProminence (the settings seam)", () => {
	it("defaults to routine + not defaultExpanded — including unregistered tools", () => {
		registerToolRenderer("plain-tool", () => null);
		expect(resolveProminence("plain-tool")).toEqual({
			prominence: "routine",
			defaultExpanded: false,
		});
		expect(resolveProminence("never-registered")).toEqual({
			prominence: "routine",
			defaultExpanded: false,
		});
	});

	it("honors a registered primary + defaultExpanded (the visualize shape)", () => {
		registerToolRenderer("viz-like-tool", () => null, {
			prominence: "primary",
			defaultExpanded: true,
		});
		expect(resolveProminence("viz-like-tool")).toEqual({
			prominence: "primary",
			defaultExpanded: true,
		});
	});

	it("'bare' chrome implies primary (a self-framed renderer can't fold into step rows)", () => {
		registerToolRenderer("bare-implies-primary", () => null, { chrome: "bare" });
		expect(resolveProminence("bare-implies-primary").prominence).toBe("primary");
	});

	it("'bare' chrome wins even over an explicit routine prominence (misregistration guard)", () => {
		registerToolRenderer("bare-declared-routine", () => null, {
			chrome: "bare",
			prominence: "routine",
		});
		expect(resolveProminence("bare-declared-routine").prominence).toBe("primary");
	});
});

describe("prefix registrations (one resolver for every registry read)", () => {
	const prefixRenderer = () => null;
	const exactRenderer = () => null;
	const longerRenderer = () => null;
	registerToolRendererPrefix("pfx__", prefixRenderer, {
		summary: () => "from prefix",
		chrome: "bare",
		defaultExpanded: true,
	});
	registerToolRendererPrefix("pfx__long__", longerRenderer, { summary: () => "from longer" });
	registerToolRenderer("pfx__exact", exactRenderer, { summary: () => "from exact" });

	it("resolves renderer, summary, chrome and prominence for a prefixed name", () => {
		expect(getToolRenderer("pfx__server__tool")).toBe(prefixRenderer);
		expect(getToolSummary(currentTranslator(), "pfx__server__tool", props({}))).toBe("from prefix");
		expect(getToolChrome("pfx__server__tool")).toBe("bare");
		expect(resolveProminence("pfx__server__tool")).toEqual({
			prominence: "primary",
			defaultExpanded: true,
		});
	});

	it("lets an exact registration beat a matching prefix", () => {
		expect(getToolRenderer("pfx__exact")).toBe(exactRenderer);
		expect(getToolSummary(currentTranslator(), "pfx__exact", props({}))).toBe("from exact");
		expect(getToolChrome("pfx__exact")).toBe("card");
		expect(resolveProminence("pfx__exact").prominence).toBe("routine");
	});

	it("prefers the longest matching prefix", () => {
		expect(getToolRenderer("pfx__long__tool")).toBe(longerRenderer);
		expect(getToolSummary(currentTranslator(), "pfx__long__tool", props({}))).toBe("from longer");
	});

	it("leaves names the prefix does not start with on the default renderer", () => {
		for (const name of ["pfx_", "x_pfx__tool", "PFX__tool"]) {
			expect(getToolRenderer(name)).toBe(DefaultToolRenderer);
			expect(getToolSummary(currentTranslator(), name, props({}))).toBe("");
			expect(resolveProminence(name)).toEqual({ prominence: "routine", defaultExpanded: false });
		}
	});

	it("never lets an empty prefix capture every tool", () => {
		registerToolRendererPrefix("", () => null);
		expect(getToolRenderer("some-unregistered-tool")).toBe(DefaultToolRenderer);
	});

	it("gives an app prefix's tools to an installed card only when its server half does not register them", () => {
		const installed = () => null;
		setInstalledToolRenderers(
			"installed-ext",
			{
				pfx__served: { renderer: installed },
				pfx__elsewhere: { renderer: installed },
				own_tool: { renderer: installed },
			},
			["pfx__served", "own_tool"],
		);
		expect(getToolRenderer("pfx__served")).toBe(prefixRenderer);
		expect(getToolRenderer("pfx__elsewhere")).toBe(installed);
		expect(getToolRenderer("own_tool")).toBe(installed);
		removeInstalledToolRenderers("installed-ext");
	});
});

describe("summaries translate through the render translator", () => {
	it("the summary receives the translator the caller renders with", async () => {
		registerToolRenderer("translated-summary-tool", () => null, {
			summary: (_props, translate) => translate("desktop.menu.edit"),
		});
		await applyLocale("de", { de: { "desktop.menu.edit": "Bearbeiten" } });
		expect(getToolSummary(currentTranslator(), "translated-summary-tool", props({}))).toBe(
			"Bearbeiten",
		);
		await applyLocale("en", {});
		expect(getToolSummary(currentTranslator(), "translated-summary-tool", props({}))).toBe("Edit");
	});
});
