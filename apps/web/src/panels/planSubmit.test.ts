import { expect, test } from "bun:test";
import { submitOnce } from "./planSubmit";

test("a box submits once until that settles, also after a failure, and does not hold up another", async () => {
	const submitted: string[] = [];
	const answer = Promise.withResolvers<void>();
	const send = (id: string, name: string, until = Promise.resolve()) =>
		submitOnce(id, () => {
			submitted.push(name);
			return until;
		});
	const first = send("a", "first", answer.promise);
	await send("a", "again");
	await send("b", "other chat");
	expect(submitted).toEqual(["first", "other chat"]);
	answer.reject(new Error("refused"));
	await expect(first).rejects.toThrow("refused");
	await send("a", "retry");
	expect(submitted).toEqual(["first", "other chat", "retry"]);
});
