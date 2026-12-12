import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Density } from "@/store";
import { DensityControl, densityLabel } from "./DensitySettings";

const render = (density: Density) =>
	renderToStaticMarkup(
		<DensityControl
			density={density}
			reset={{ changed: density !== 0, onReset: () => {} }}
			onChange={() => {}}
		/>,
	);

const slider = (markup: string) =>
	markup.match(/<input[^>]*data-testid="density-input"[^>]*>/)?.[0] ?? "";

describe("the Density setting", () => {
	test("labels the default stop by name and the others by their signed offset", () => {
		expect(densityLabel(0, "Default")).toBe("Default");
		expect(densityLabel(-2, "Default")).toBe("−2");
		expect(densityLabel(-1, "Default")).toBe("−1");
		expect(densityLabel(1, "Default")).toBe("+1");
		expect(densityLabel(2, "Default")).toBe("+2");
	});

	test("is a device-scoped five-stop slider marked at Default, with no Reset on the default", () => {
		const markup = render(0);
		expect(markup).toContain('data-scope="device"');
		expect(markup).toContain('data-setting-id="density"');
		expect(slider(markup)).toContain('min="-2"');
		expect(slider(markup)).toContain('max="2"');
		expect(slider(markup)).toContain('value="0"');
		expect(slider(markup)).toContain('aria-valuetext="Default"');
		expect(markup).toContain("Denser");
		expect(markup).toContain("Roomier");
		expect(markup).not.toContain('data-testid="settings-reset-density"');
		expect(markup).toMatch(/<span aria-hidden="true" class="invisible"><button[^>]*disabled=""/);
	});

	test("shows the chosen stop and offers Reset once it is off Default", () => {
		const markup = render(-2);
		expect(slider(markup)).toContain('value="-2"');
		expect(markup).toMatch(/data-testid="density-value"[^>]*>−2</);
		expect(markup).toContain('data-testid="settings-reset-density"');
	});
});
