import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { INITIAL_EMBEDDED_HOST_GLOBAL, injectEmbeddedHost } from "./embeddedHost";

test("embedded-host injection installs the boolean before the preload source", () => {
	for (const embeddedHost of [true, false]) {
		const preload = injectEmbeddedHost(
			`globalThis.observed = globalThis.${INITIAL_EMBEDDED_HOST_GLOBAL};`,
			embeddedHost,
		);
		const context: { observed?: unknown } = {};
		runInNewContext(preload, context);
		expect(context.observed).toBe(embeddedHost);
		expect(preload.indexOf(INITIAL_EMBEDDED_HOST_GLOBAL)).toBeLessThan(
			preload.indexOf("globalThis.observed"),
		);
	}
});
