import { expect, test } from "bun:test";
import { withRestoredDraft } from "./restoredDraft";

test("text restored meanwhile goes above the held draft", () => {
	expect(withRestoredDraft("queued", "held")).toBe("queued\n\nheld");
	expect(withRestoredDraft("queued", "")).toBe("queued");
	expect(withRestoredDraft("queued", "  ")).toBe("queued");
	expect(withRestoredDraft("second", withRestoredDraft("first", "held"))).toBe(
		"second\n\nfirst\n\nheld",
	);
});
