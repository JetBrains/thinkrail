import { describe, expect, test } from "bun:test";
import { withoutSentDraft, withRestoredDraft, withReturnedText } from "./index";

describe("a draft held by an upload", () => {
	test("text restored meanwhile goes above the held draft", () => {
		expect(withRestoredDraft("queued", "held")).toBe("queued\n\nheld");
		expect(withRestoredDraft("queued", "")).toBe("queued");
		expect(withRestoredDraft("queued", "  ")).toBe("queued");
		expect(withRestoredDraft("second", withRestoredDraft("first", "held"))).toBe(
			"second\n\nfirst\n\nheld",
		);
	});

	test("an accepted send removes only the text it sent", () => {
		expect(withoutSentDraft("held", "held")).toBe("");
		expect(withoutSentDraft("queued\n\nheld", "held")).toBe("queued");
		expect(withoutSentDraft("second\n\nfirst\n\nheld", "held")).toBe("second\n\nfirst");
		expect(withoutSentDraft("queued", "")).toBe("queued");
		expect(withoutSentDraft("replaced", "held")).toBe("replaced");
		expect(withoutSentDraft("", "")).toBe("");
	});
});

test("a message put on top leaves the draft below it exactly as typed", () => {
	const typed = "\n\nship build";
	const { draft } = withReturnedText(typed, [], { text: "earlier", sentAt: 1 });
	expect(withoutSentDraft(draft, typed)).toBe("earlier");
});
