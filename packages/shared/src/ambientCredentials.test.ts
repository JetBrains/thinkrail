import { expect, test } from "bun:test";
import { stripAmbientPiCredentials } from "./ambientCredentials";

test("stripAmbientPiCredentials removes credential names in any case, in place, and keeps the rest", () => {
	const env: NodeJS.ProcessEnv = {
		ANTHROPIC_API_KEY: "a",
		openai_api_key: "b",
		AwS_pRoFiLe: "c",
		PATH: "/bin",
	};
	expect(stripAmbientPiCredentials(env)).toBe(env);
	expect(env).toEqual({ PATH: "/bin" });
});
