import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PLAN_TOOL } from "./profile";

export interface PlanWrite {
	sessionId: string;
	path: string;
}

export interface PlanToolOptions {
	planDir: (ctx: ExtensionContext) => string;
	onWritten?: (write: PlanWrite) => void;
}

function planPath(planDir: string, sessionId: string): string {
	return join(planDir, `${sessionId.replace(/[^\w-]/g, "_")}.md`);
}

export function createPlanTool(options: PlanToolOptions): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: PLAN_TOOL,
			label: "Write plan",
			description:
				"Save your plan as Markdown to your own plan file and get its path back. Each call replaces the whole file, so write the complete plan once; this is the only file you can write.",
			parameters: Type.Object({
				content: Type.String({ minLength: 1, description: "The complete plan in Markdown" }),
			}),
			async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
				const sessionId = ctx.sessionManager.getSessionId();
				const dir = options.planDir(ctx);
				const path = planPath(dir, sessionId);
				mkdirSync(dir, { recursive: true });
				writeFileSync(path, params.content.endsWith("\n") ? params.content : `${params.content}\n`);
				options.onWritten?.({ sessionId, path });
				const lines = params.content.split("\n").length;
				return {
					content: [
						{
							type: "text",
							text: `Plan saved to ${path} (${lines} line${lines === 1 ? "" : "s"}). Another write_plan call replaces it.`,
						},
					],
					details: { path },
				};
			},
		});
	};
}
