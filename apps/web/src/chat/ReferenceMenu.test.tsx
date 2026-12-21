import { expect, test } from "bun:test";
import type { IssueReference } from "@thinkrail/contracts";
import { EN } from "@thinkrail/locales";
import { renderToStaticMarkup } from "react-dom/server";
import { ReferenceMenu } from "./ReferenceMenu";
import { referencesToShow } from "./referenceSearch";

const noop = () => {};
const text = (key: string) => String(EN[key as keyof typeof EN]).replaceAll("'", "&#x27;");
const row = (number: number, over: Partial<IssueReference> = {}): IssueReference => ({
	kind: "issue",
	number,
	title: `Item ${number}`,
	url: `https://github.com/acme/app/issues/${number}`,
	state: "open",
	...over,
});

test("only an answer with rows or a fixable problem is shown; no GitHub and no rows show nothing", () => {
	expect(referencesToShow({ references: [] }, "", "")).toBeNull();
	expect(referencesToShow({ references: [], unavailable: "not-github" }, "", "")).toBeNull();
	expect(referencesToShow({ references: [], unavailable: "unauthenticated" }, "", "x")).toEqual({
		references: [],
		problem: "unauthenticated",
	});
	expect(referencesToShow({ references: [row(1)] }, "", "")).toEqual({
		references: [row(1)],
		problem: null,
	});
});

test("an answer to an earlier query keeps only the rows the typed text still names", () => {
	const page = {
		references: [
			row(410, { title: "Add search" }),
			row(41, { title: "Make settings searchable" }),
			row(42, { title: "Settings crash" }),
		],
	};
	expect(referencesToShow(page, "4", "41")?.references.map((r) => r.number)).toEqual([41]);
	expect(referencesToShow(page, "4", "43")).toBeNull();
	expect(referencesToShow(page, "", "SETT")?.references.map((r) => r.number)).toEqual([41, 42]);
	expect(referencesToShow(page, "", "zz")).toBeNull();
	expect(referencesToShow(page, "4", "4")?.references).toHaveLength(3);
});

test("each row names its kind and state, its number and title", () => {
	const html = renderToStaticMarkup(
		<ReferenceMenu
			references={[
				row(1),
				row(2, { state: "closed" }),
				row(3, { state: "closed", notPlanned: true }),
				row(4, { kind: "pull-request", draft: true }),
				row(5, { kind: "pull-request", state: "merged" }),
				row(6, { kind: "pull-request", state: "closed" }),
				row(7, { kind: "pull-request" }),
			]}
			problem={null}
			activeIndex={1}
			onPick={noop}
			onHover={noop}
			onRetry={noop}
		/>,
	);
	expect([...html.matchAll(/data-state="([a-z-]+)"/g)].map((match) => match[1])).toEqual([
		"issue-open",
		"issue-closed",
		"issue-not-planned",
		"pull-draft",
		"pull-merged",
		"pull-closed",
		"pull-open",
	]);
	expect(html).toContain(`aria-label="${text("chat.composer.reference.issueNotPlanned")}"`);
	expect(html).toContain("#5");
	expect(html).toContain("Item 6");
});

test("a problem replaces the rows with its hint, and only a failure offers Retry", () => {
	const render = (problem: "missing" | "unauthenticated" | "failed") =>
		renderToStaticMarkup(
			<ReferenceMenu
				references={[]}
				problem={problem}
				activeIndex={0}
				onPick={noop}
				onHover={noop}
				onRetry={noop}
			/>,
		);
	expect(render("missing")).toContain(text("chat.composer.reference.ghMissing"));
	expect(render("unauthenticated")).toContain(text("chat.composer.reference.integrations"));
	expect(render("unauthenticated")).not.toContain("reference-retry");
	expect(render("failed")).toContain("reference-retry");
});
