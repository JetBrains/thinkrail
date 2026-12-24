import { expect, test } from "bun:test";
import { readSurfaceSeed, SHELL_ORIGIN, surfaceBridges } from "./surfaceSeed";

test("only the local host's surface gets the update controls and the clipboard reader", () => {
	expect(surfaceBridges(true)).toEqual({ updates: true, clipboard: true });
	expect(surfaceBridges(false)).toEqual({ updates: false, clipboard: false });
});

test("a seed grants a bridge only when it says so exactly", () => {
	const local = { shellOrigin: SHELL_ORIGIN, ...surfaceBridges(true) };
	expect(readSurfaceSeed(local)).toEqual(local);
	const remote = { shellOrigin: SHELL_ORIGIN, ...surfaceBridges(false) };
	expect(readSurfaceSeed(remote)).toEqual(remote);
	for (const value of [undefined, null, {}, { clipboard: "true", updates: 1 }]) {
		expect(readSurfaceSeed(value)).toEqual({
			shellOrigin: SHELL_ORIGIN,
			updates: false,
			clipboard: false,
		});
	}
});
