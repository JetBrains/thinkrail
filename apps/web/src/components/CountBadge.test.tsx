import { expect, test } from "bun:test";
import { currentTranslator } from "@thinkrail/locales/react";
import { renderToStaticMarkup } from "react-dom/server";
import { badgedName, CountBadge } from "./CountBadge";

const t = currentTranslator();

test("a count badge shows the number alone in its tone, hidden from assistive technology", () => {
	const markup = (tone: "error" | "warning" | "info", count = 3) =>
		renderToStaticMarkup(
			<CountBadge badge={{ count, tone, label: "x" }} testId="badge" className="ml-auto" />,
		);
	expect(markup("error")).toMatch(/^<span aria-hidden="true" data-testid="badge"[^>]*>3<\/span>$/);
	expect(markup("error")).toContain(
		"border-feedback-error-muted bg-feedback-error-subtle text-feedback-error",
	);
	expect(markup("warning")).toContain("text-feedback-warning");
	expect(markup("info")).toContain("text-feedback-info");
	expect(markup("info")).toContain("ml-auto");
	expect(markup("info", 1234)).toContain(">1,234<");
	expect(markup("info")).not.toContain(">x<");
});

test("its owner says the count after its own name, and nothing without a badge", () => {
	const badge = { count: 3, tone: "error", label: "3 findings to look at" } as const;
	expect(badgedName(t, "Insights", badge)).toBe("Insights · 3 findings to look at");
	expect(badgedName(t, "Insights", undefined)).toBe("Insights");
});
