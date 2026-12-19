import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createPlanTool, type PlanWrite, planWrittenBy } from "./planArtifact";

type ToolContext = Parameters<ToolDefinition["execute"]>[4];

const root = mkdtempSync(join(tmpdir(), "pi-subagents-plan-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function planTool(onWritten?: (write: PlanWrite) => void) {
	let tool: ToolDefinition | undefined;
	const pi = {
		registerTool: (definition: ToolDefinition) => {
			tool = definition;
		},
	} as unknown as ExtensionAPI;
	void createPlanTool({
		planDir: (ctx) => join(ctx.cwd, "plans"),
		...(onWritten ? { onWritten } : {}),
	})(pi);
	if (!tool) throw new Error("write_plan not registered");
	const registered = tool;
	return (sessionId: string, content: string) =>
		registered.execute("call-1", { content }, undefined, undefined, {
			cwd: root,
			sessionManager: { getSessionId: () => sessionId },
		} as unknown as ToolContext);
}

test("write_plan keeps one file per child under the plan dir and replaces it on later calls", async () => {
	const writes: PlanWrite[] = [];
	const write = planTool((written) => writes.push(written));
	const first = await write("child-a", "# Plan\n\n1. First");
	const path = join(root, "plans", "child-a.md");
	const firstAt = Math.round(statSync(path).mtimeMs);
	expect(first.details).toEqual({ path, writtenAt: firstAt });
	expect(JSON.stringify(first.content)).toContain(path);
	await Bun.sleep(5);
	await write("child-a", "# Plan v2");
	await write("child-b", "# Other");
	const secondAt = Math.round(statSync(path).mtimeMs);
	expect(readFileSync(path, "utf8")).toBe("# Plan v2\n");
	expect(readdirSync(join(root, "plans")).sort()).toEqual(["child-a.md", "child-b.md"]);
	const otherPath = join(root, "plans", "child-b.md");
	expect(writes).toEqual([
		{ sessionId: "child-a", path, writtenAt: firstAt },
		{ sessionId: "child-a", path, writtenAt: secondAt },
		{ sessionId: "child-b", path: otherPath, writtenAt: Math.round(statSync(otherPath).mtimeMs) },
	]);
	expect(planWrittenBy("child-a")).toEqual({ path, writtenAt: secondAt });
	expect(planWrittenBy("child-c")).toBeUndefined();
});

test("a session id cannot steer the plan path out of the plan dir", async () => {
	const result = await planTool()("../../escape", "x");
	expect(result.details).toMatchObject({ path: join(root, "plans", "______escape.md") });
});
