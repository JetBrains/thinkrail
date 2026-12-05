import { expect, test } from "bun:test";
import { currentTranslator } from "@thinkrail/locales/react";
import { renderToStaticMarkup } from "react-dom/server";
import { badgedName, CountBadge } from "./CountBadge";

const t = currentTranslator();

test("a count badge is the number alone as a quiet footnote, hidden from assistive technology", () => {
	const markup = (count = 3) =>
		renderToStaticMarkup(
			<CountBadge badge={{ count, label: "x" }} testId="badge" className="pl-2" />,
		);
	expect(markup()).toMatch(/^<span aria-hidden="true" data-testid="badge"[^>]*>3<\/span>$/);
	expect(markup()).toContain("tr-text-caption text-text-subtle");
	expect(markup()).not.toMatch(/feedback|border|rounded/);
	expect(markup()).toContain("pl-2");
	expect(markup(1234)).toContain(">1,234<");
	expect(markup()).not.toContain(">x<");
});

test("its owner says the count after its own name, and nothing without a badge", () => {
	const badge = { count: 3, label: "3 findings to look at" } as const;
	expect(badgedName(t, "Insights", badge)).toBe("Insights · 3 findings to look at");
	expect(badgedName(t, "Insights", undefined)).toBe("Insights");
});
