import { expect, test } from "bun:test";
import { CodedError, errorCodeOf, errorDetailOf } from "./codedError";

test("a coded error keeps its English message and carries the reason the host gave it", () => {
	const error = new CodedError("NOT_GIT", "Not a git repository: /repo", {
		reason: "not-repository",
		params: { path: "/repo" },
	});
	expect(error.message).toBe("Not a git repository: /repo");
	expect(errorCodeOf(error)).toBe("NOT_GIT");
	expect(errorDetailOf(error)).toEqual({ reason: "not-repository", params: { path: "/repo" } });
});

test("the detail is optional and read only from a CodedError", () => {
	expect(errorDetailOf(new CodedError("ALREADY_OPEN", "already open"))).toBeUndefined();
	for (const error of [
		new Error("Not a git repository"),
		{ code: "NOT_GIT", detail: { reason: "not-repository" } },
		null,
	]) {
		expect(errorDetailOf(error)).toBeUndefined();
	}
});
