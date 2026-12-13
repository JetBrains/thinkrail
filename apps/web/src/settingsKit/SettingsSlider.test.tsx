import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsSliderScale, sliderOffsetLabel } from "./SettingsSlider";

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
	expect(markup).toMatch(
		/<span class="shrink-0">Denser<\/span><div class="min-w-96 grow basis-160"><input/,
	);
});
