import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSliderScale, sliderOffsetLabel, sliderPage } from "./SettingsSlider";

test("an offset reads as the default's name at zero and as a signed number elsewhere", () => {
	expect(sliderOffsetLabel(0, "Default")).toBe("Default");
	expect(sliderOffsetLabel(2, "Default")).toBe("+2");
	expect(sliderOffsetLabel(-70, "Default")).toBe("−70");
});

test("the value cell reserves every text it can show, so the track keeps its width as the value changes", () => {
	const markup = renderToStaticMarkup(
		<SettingsSliderScale
			lowLabel="Denser"
			highLabel="Roomier"
			valueText="−1"
			reservedTexts={["Default", "−2", "+2"]}
			valueTestId="value"
		>
			<input type="range" aria-label="density" />
		</SettingsSliderScale>,
	);
	for (const text of ["Default", "−2", "+2"]) {
		expect(markup).toContain(
			`<span aria-hidden="true" class="invisible col-start-1 row-start-1">${text}</span>`,
		);
	}
	expect(markup).toContain('<span data-testid="value" class="col-start-1 row-start-1">−1</span>');
	expect(markup).toContain("grid-cols-[auto_minmax(--spacing(96),1fr)_auto]");
	expect(markup).toMatch(
		/<span class="wrap-anywhere hyphens-auto">Denser<\/span><div class="min-w-0"><input/,
	);
});

test("Page Up and Page Down move a tenth of the range, never less than one step", () => {
	expect(sliderPage(-2, 2, 1)).toBe(1);
	expect(sliderPage(-70, 130, 10)).toBe(20);
	expect(sliderPage(0, 100, 1)).toBe(10);
});
