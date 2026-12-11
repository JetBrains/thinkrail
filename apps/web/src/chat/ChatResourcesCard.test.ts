import { expect, test } from "bun:test";
import { resourcesCardPlacement } from "./ChatResourcesCard";

const base = { available: true, toolShown: false, pinned: false, attention: true, open: false };

test("an unpinned card floats only while opened", () => {
	expect(resourcesCardPlacement(base)).toBeNull();
	expect(resourcesCardPlacement({ ...base, open: true })).toBe("floating");
});

test("a pinned card docks while work runs or a server needs attention, and leaves when all settles", () => {
	expect(resourcesCardPlacement({ ...base, pinned: true })).toBe("docked");
	expect(resourcesCardPlacement({ ...base, pinned: true, open: true })).toBe("docked");
	expect(resourcesCardPlacement({ ...base, pinned: true, attention: false })).toBeNull();
	expect(resourcesCardPlacement({ ...base, pinned: true, attention: false, open: true })).toBe(
		"floating",
	);
});

test("no card while the Resources tool shows or the host has no resources", () => {
	for (const pinned of [false, true]) {
		expect(resourcesCardPlacement({ ...base, pinned, open: true, toolShown: true })).toBeNull();
		expect(resourcesCardPlacement({ ...base, pinned, open: true, available: false })).toBeNull();
	}
});
