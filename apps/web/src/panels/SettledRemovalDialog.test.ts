import { expect, test } from "bun:test";
import type { WorkspaceRemovalCheck } from "@thinkrail/contracts";
import { removalFlag } from "./SettledRemovalDialog";

test("only a complete clean check clears a row for removal", () => {
	const clean = { dirty: 0, unpushed: 0, reviewOpen: false, movable: true };
	const rows: WorkspaceRemovalCheck[] = [
		{ id: "clean", ...clean },
		{ id: "dirty", ...clean, dirty: 2 },
		{ id: "ahead", ...clean, unpushed: 1 },
		{ id: "unknown", ...clean, dirty: null },
		{ id: "unmeasured", ...clean, movable: null },
		{ id: "signed-out", ...clean, reviewOpen: null },
		{ id: "open", ...clean, reviewOpen: true },
		{ id: "submodule", ...clean, movable: false },
		{ id: "dirty-open", ...clean, dirty: 1, reviewOpen: true },
	];
	const ready = { kind: "ready" as const, byId: new Map(rows.map((row) => [row.id, row])) };
	expect(removalFlag({ kind: "checking" }, "clean")).toBe("checking");
	expect(removalFlag({ kind: "failed" }, "clean")).toBe("unchecked");
	expect(removalFlag(ready, "clean")).toBeNull();
	expect(removalFlag(ready, "dirty")).toBe("dirty");
	expect(removalFlag(ready, "ahead")).toBe("unpushed");
	expect(removalFlag(ready, "unknown")).toBe("unchecked");
	expect(removalFlag(ready, "unmeasured")).toBe("unchecked");
	expect(removalFlag(ready, "signed-out")).toBe("reviewUnchecked");
	expect(removalFlag(ready, "open")).toBe("reviewOpen");
	expect(removalFlag(ready, "submodule")).toBe("submodules");
	expect(removalFlag(ready, "dirty-open")).toBe("dirty");
	expect(removalFlag(ready, "missing")).toBe("unchecked");
});
