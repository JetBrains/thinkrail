import { expect, test } from "bun:test";
import { validate } from "@octokit/graphql-schema";
import { authorsQuery, searchQuery, sizesQuery } from "./providerReply";

test("GitHub's published schema accepts every query we send", () => {
	for (const query of [searchQuery(20), authorsQuery(100), sizesQuery([7, 12])]) {
		expect(validate(query).map((error) => error.message)).toEqual([]);
	}
});
