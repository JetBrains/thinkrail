import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
	isPlanDecisionMessage,
	PLAN_DECISION_CUSTOM_TYPE,
	type PlanDecision,
	type PlanDecisionDetails,
	planDecisionKey,
	readSubagentPlan,
	type SubagentPlan,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import {
	appendHostNoticeToSession,
	assertHostNoticeReady,
	type StageInput,
	sendHostMessageToSession,
	sessionTranscriptMessages,
	withSessionResources,
} from "./agentSessionManager";
import { PLAN_DIR } from "./delegation";
import { startForUserCoded } from "./userSubagent";

export interface PlanDecisionRequest {
	childSessionId: string;
	planPath: string;
	decision: PlanDecision;
	model?: string;
}

export type PlanDelivery = (send: (stage?: StageInput) => Promise<void>) => Promise<void>;

const WORKER_AGENT = "worker";
const MAX_PLAN_CHARS = 100_000;
const claimed = new Set<string>();

function messageDetails(message: TranscriptMessage): unknown {
	return message.role === "custom" || message.role === "toolResult" ? message.details : undefined;
}

function recordedPlan(
	messages: readonly TranscriptMessage[],
	{ childSessionId, planPath }: PlanDecisionRequest,
): SubagentPlan | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		const details = message ? messageDetails(message) : undefined;
		if (Reflect.get(Object(details), "childSessionId") !== childSessionId) continue;
		const plan = readSubagentPlan(details);
		if (plan?.path === planPath) return plan;
	}
	return undefined;
}

function insidePlanDir(cwd: string, path: string): boolean {
	const rel = relative(resolve(cwd, PLAN_DIR), resolve(path));
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function decidedIn(messages: readonly TranscriptMessage[], key: string): boolean {
	return messages.some(
		(message) =>
			isPlanDecisionMessage(message) &&
			planDecisionKey(message.details.planPath, message.details.writtenAt) === key,
	);
}

function readPlan(path: string): string {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw new CodedError("PLAN_NOT_FOUND", `The plan file is gone: ${path}`);
	}
	return text.length > MAX_PLAN_CHARS
		? `${text.slice(0, MAX_PLAN_CHARS)}\n[truncated; the whole plan is in ${path}]`
		: text.trimEnd();
}

function implementHereText(details: PlanDecisionDetails, plan: string): string {
	return `The user approved the plan from the planner (${details.childSessionId}) and wants you to implement it here. First write it into your TODO plan with todo_write (one group per task, its steps inside), then work the steps in order.

The plan as it is now in ${details.planPath} (the user may have edited it):

${plan}`;
}

function workerTask(plan: string): string {
	return `Implement this approved plan.\n\n${plan}`;
}

function handedText(details: PlanDecisionDetails): string {
	const where =
		details.decision === "isolated"
			? " in its own worktree; its changes reach this workspace only when the user applies them"
			: " in the background";
	return `The user handed the plan from the planner (${details.childSessionId}) to a worker subagent (${details.workerSessionId}) that implements it${where}; its report arrives on its own. Do not implement the plan yourself.`;
}

function asideText(details: PlanDecisionDetails): string {
	return `The user set the plan from the planner (${details.childSessionId}) aside. Do not implement it unless they ask you to.`;
}

function claimPlan(
	sessionId: string,
	request: Pick<PlanDecisionRequest, "childSessionId" | "planPath" | "decision">,
	cwd: string,
): { decided: PlanDecisionDetails; release: () => void } {
	const messages = sessionTranscriptMessages(sessionId);
	const plan = recordedPlan(messages, request);
	if (!plan || !insidePlanDir(cwd, plan.path))
		throw new CodedError("PLAN_NOT_FOUND", "This chat has no such plan.");
	const key = planDecisionKey(plan.path, plan.writtenAt);
	const claim = `${sessionId}\n${key}`;
	if (claimed.has(claim) || decidedIn(messages, key))
		throw new CodedError("PLAN_DECIDED", "This plan has already been decided.");
	claimed.add(claim);
	return {
		decided: {
			childSessionId: request.childSessionId,
			planPath: plan.path,
			writtenAt: plan.writtenAt,
			decision: request.decision,
		},
		release: () => claimed.delete(claim),
	};
}

function batchText(details: PlanDecisionDetails): string {
	return `The user handed the plan from the planner (${details.childSessionId}) to a best-of batch (${details.batchId}): several candidates implement it in their own worktrees, and the user compares them and applies one. Do not implement the plan yourself.`;
}

/** Hands a plan to a batch the caller starts with its task; the decision is recorded once it exists. */
export function decidePlanForBatch(
	workspaceId: string,
	sessionId: string,
	request: Pick<PlanDecisionRequest, "childSessionId" | "planPath">,
	cwd: string,
	start: (task: string) => Promise<string>,
): Promise<PlanDecisionDetails> {
	return withSessionResources(workspaceId, sessionId, cwd, async (_commands, subagents) => {
		const { decided, release } = claimPlan(sessionId, { ...request, decision: "best-of" }, cwd);
		let batchId: string;
		try {
			const task = workerTask(readPlan(decided.planPath));
			assertHostNoticeReady(sessionId);
			batchId = await start(task);
		} catch (error) {
			release();
			throw error;
		}
		const handed: PlanDecisionDetails = { ...decided, batchId };
		subagents.notify({
			customType: PLAN_DECISION_CUSTOM_TYPE,
			content: batchText(handed),
			details: handed,
		});
		return handed;
	});
}

export function decidePlan(
	workspaceId: string,
	sessionId: string,
	request: PlanDecisionRequest,
	cwd: string,
	deliver: PlanDelivery = (send) => send(),
): Promise<PlanDecisionDetails> {
	return withSessionResources(workspaceId, sessionId, cwd, async (_commands, subagents) => {
		const { decided, release } = claimPlan(sessionId, request, cwd);
		const model = request.model;
		let workerSessionId: string;
		try {
			const text = readPlan(decided.planPath);
			if (request.decision === "here") {
				await deliver((stage) =>
					sendHostMessageToSession(
						sessionId,
						PLAN_DECISION_CUSTOM_TYPE,
						implementHereText(decided, text),
						decided,
						{ ...(stage ? { stage } : {}), onDropped: release },
					).catch((error: unknown) => {
						release();
						throw error;
					}),
				);
				return decided;
			}
			if (request.decision === "aside") {
				await appendHostNoticeToSession(
					sessionId,
					PLAN_DECISION_CUSTOM_TYPE,
					asideText(decided),
					decided,
				);
				return decided;
			}
			assertHostNoticeReady(sessionId);
			({ childSessionId: workerSessionId } = await startForUserCoded(subagents, {
				agent: WORKER_AGENT,
				task: workerTask(text),
				...(model ? { model } : {}),
				...(request.decision === "isolated" ? { access: "isolated" as const } : {}),
			}));
		} catch (error) {
			release();
			throw error;
		}
		const handed: PlanDecisionDetails = {
			...decided,
			workerSessionId,
			...(model ? { model } : {}),
		};
		subagents.notify({
			customType: PLAN_DECISION_CUSTOM_TYPE,
			content: handedText(handed),
			details: handed,
		});
		return handed;
	});
}
