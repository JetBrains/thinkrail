import { expect, test } from "bun:test";
import { AMBIENT_PI_CREDENTIAL_ENV_NAMES } from "@thinkrail/shared/ambientCredentials";

test("the test preload removes every ambient provider credential", () => {
	const ambient = new Set<string>(AMBIENT_PI_CREDENTIAL_ENV_NAMES);
	expect(Object.keys(process.env).filter((name) => ambient.has(name.toUpperCase()))).toEqual([]);
});
