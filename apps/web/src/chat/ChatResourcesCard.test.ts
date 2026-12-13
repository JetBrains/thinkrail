import { expect, test } from "bun:test";
import { resourcesCardCoversLatest, resourcesCardPlacement } from "./ChatResourcesCard";

const base = { available: true, toolShown: false, pinned: false, attention: true, open: false };

test("an unpinned card floats only while opened", () => {
	expect(resourcesCardPlacement(base)).toBeNull();
	expect(resourcesCardPlacement({ ...base, open: true })).toBe("floating");
});

test("a pinned card docks while work runs or a server needs attention, and leaves when all settles", () => {
	expect(resourcesCardPlacement({ ...base, pinned: true })).toBe("docked");
	expect(resourcesCardPlacement({ ...base, pinned: true, open: true })).toBe("docked");
	expect(resourcesCardPlacement({ ...base, pinned: true, attention: false })).toBeNull();
});

test("with nothing running and no server needing attention there is no card at all, open or pinned", () => {
	for (const pinned of [false, true]) {
		expect(resourcesCardPlacement({ ...base, pinned, attention: false, open: true })).toBeNull();
	}
	expect(resourcesCardPlacement({ ...base, open: true })).toBe("floating");
});

test("no card while the Resources tool shows or the host has no resources", () => {
	for (const pinned of [false, true]) {
		expect(resourcesCardPlacement({ ...base, pinned, open: true, toolShown: true })).toBeNull();
		expect(resourcesCardPlacement({ ...base, pinned, open: true, available: false })).toBeNull();
	}
});

test("only a floating card over the latest edge holds a reply's acknowledgement", () => {
	expect(
		resourcesCardCoversLatest({ placement: "floating", edge: "bottom", order: "oldest-first" }),
	).toBe(true);
	expect(
		resourcesCardCoversLatest({ placement: "floating", edge: "header", order: "newest-first" }),
	).toBe(true);
	expect(
		resourcesCardCoversLatest({ placement: "floating", edge: "bottom", order: "newest-first" }),
	).toBe(false);
	for (const placement of ["docked", null] as const) {
		expect(resourcesCardCoversLatest({ placement, edge: "bottom", order: "oldest-first" })).toBe(
			false,
		);
		expect(resourcesCardCoversLatest({ placement, edge: "header", order: "newest-first" })).toBe(
			false,
		);
	}
});
