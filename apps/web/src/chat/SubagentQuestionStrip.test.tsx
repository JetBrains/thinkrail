import { expect, test } from "bun:test";
import type { SubagentQuestionSummary } from "@thinkrail/contracts";
import { currentTranslator } from "@thinkrail/locales/react";
import { renderToStaticMarkup } from "react-dom/server";
import { questionStatus, SubagentQuestionStrip } from "./SubagentQuestionStrip";

const base: SubagentQuestionSummary = {
	questionId: "q_1",
	question: "Which database?",
	path: ["worker"],
	route: "parent",
	state: "open",
	askedAt: 1,
};

test("each question says who holds it, who answered and what", () => {
	const t = currentTranslator();
	expect(questionStatus(t, base)).toBe("Waiting for its parent");
	expect(questionStatus(t, { ...base, route: "user" })).toBe("Waiting for you");
	const answered = { ...base, state: "answered" as const, answer: "Postgres" };
	expect(questionStatus(t, { ...answered, answeredBy: "parent" })).toBe(
		"Parent answered: Postgres",
	);
	expect(questionStatus(t, { ...answered, answeredBy: "user" })).toBe("You answered: Postgres");
	expect(questionStatus(t, { ...answered, answeredBy: "user", overridden: true })).toBe(
		"You overrode the parent: Postgres",
	);
	expect(questionStatus(t, { ...base, state: "declined" })).toBe(
		"No answer, so it went on with its own assumptions",
	);
	expect(questionStatus(t, { ...base, state: "interrupted" })).toBe("Interrupted by a restart");
});

test("Override appears on a parent's answer, Answer before it replies, Answer in chat for the user's own", () => {
	const html = renderToStaticMarkup(
		<SubagentQuestionStrip
			workspaceId="w"
			sessionId="s"
			questions={[
				{ ...base, questionId: "q_a", state: "answered", answeredBy: "parent", answer: "MySQL" },
				{ ...base, questionId: "q_b" },
				{ ...base, questionId: "q_c", route: "user" },
				{ ...base, questionId: "q_d", state: "cancelled" },
			]}
		/>,
	);
	const row = (id: string) =>
		html.slice(html.indexOf(`data-question-id="${id}"`)).split("</p></div>")[1] ?? "";
	expect(row("q_a")).toContain(">Override<");
	expect(row("q_b")).toContain(">Answer<");
	expect(row("q_c")).toContain(">Answer in chat<");
	expect(row("q_d")).not.toContain("<button");
	expect(
		renderToStaticMarkup(<SubagentQuestionStrip workspaceId="w" sessionId="s" questions={[]} />),
	).toBe("");
});
