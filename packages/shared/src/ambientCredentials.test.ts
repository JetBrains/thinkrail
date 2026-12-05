import { expect, test } from "bun:test";
import { stripAmbientPiCredentials } from "./ambientCredentials";

test("stripAmbientPiCredentials removes credential names in any case and keeps the rest", () => {
	const env = { ANTHROPIC_API_KEY: "a", openai_api_key: "b", AWS_PROFILE: "c", PATH: "/bin" };
	expect(stripAmbientPiCredentials(env)).toEqual({ PATH: "/bin" });
});
