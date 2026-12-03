import { expect, test } from "bun:test";
import { escapeDraft, shouldCommitDraft } from "./settingsDraft";

test("Esc reverts a dirty draft and says it handled the key", () => {
	expect(escapeDraft("90", "80")).toEqual({ next: "80", reverted: true });
	expect(escapeDraft("", "80")).toEqual({ next: "80", reverted: true });
});

test("Esc in a clean field is left for the next step", () => {
	expect(escapeDraft("80", "80")).toEqual({ next: "80", reverted: false });
});

test("a draft commits once, only when edited, valid and different from what the host holds", () => {
	const draft = { draft: "90", invalid: false, submitted: null, authoritative: "80", edited: true };
	expect(shouldCommitDraft(draft)).toBe(true);
	expect(shouldCommitDraft({ ...draft, invalid: true })).toBe(false);
	expect(shouldCommitDraft({ ...draft, submitted: "90" })).toBe(false);
	expect(shouldCommitDraft({ ...draft, authoritative: "90" })).toBe(false);
});

test("a draft nobody typed into since the host's echo is never re-sent", () => {
	expect(
		shouldCommitDraft({
			draft: "2",
			invalid: false,
			submitted: null,
			authoritative: "",
			edited: false,
		}),
	).toBe(false);
});
