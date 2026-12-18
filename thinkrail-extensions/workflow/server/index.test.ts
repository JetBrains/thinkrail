import { expect, test } from "bun:test";
import workflow from "pi-thinkrail-workflow/index.ts";
import extension from "./index";

test("wraps the workflow package as a switchable extension with its skills", () => {
	expect(extension.name).toBe("workflow");
	expect(extension.extensions).toEqual([workflow]);
	expect(extension.skillPackages).toEqual(["pi-thinkrail-workflow"]);
});
