import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { withFramesWhileHidden } from "./hiddenWindow";

const PRELOAD = "requestAnimationFrame(() => { reached(); });";

test("a hidden window's page gets its animation frames although nothing is painted", async () => {
	await new Promise<void>((reached) => {
		runInNewContext(withFramesWhileHidden(PRELOAD, true), {
			setTimeout,
			clearTimeout,
			performance,
			reached,
		});
	});
	expect(withFramesWhileHidden(PRELOAD, false)).toBe(PRELOAD);
});
