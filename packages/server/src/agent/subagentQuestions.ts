import {
	type SessionInputState,
	SUBAGENT_QUESTION_INTERACTION_PREFIX,
	type SubagentQuestionSummary,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { DelegationService } from "pi-delegation";
import {
	questionBookFor,
	type SubagentQuestion,
	SubagentQuestionError,
	type UserReply,
} from "pi-subagents";
import { withSessionResources } from "./agentSessionManager";
import { liveDelegationService } from "./delegation";

export type SubagentQuestionInput = Extract<SessionInputState, { kind: "subagent-question" }>;

export const ASK_USER_QUESTION_TOOL = "ask_user_question";

const HEADER_LIMIT = 16;
const LABEL_LIMIT = 60;

function clip(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function optionLabels(options: readonly string[] | undefined): ReadonlyMap<string, string> {
	const labels = new Map<string, string>();
	for (const option of new Set(options)) {
		let label = clip(option, LABEL_LIMIT);
		for (let copy = 2; labels.has(label); copy++) {
			const suffix = ` (${copy})`;
			label = `${clip(option, LABEL_LIMIT - suffix.length)}${suffix}`;
		}
		labels.set(label, option);
	}
	return labels;
}

export function subagentQuestionArgs(question: SubagentQuestion): Record<string, unknown> {
	const labels = [...optionLabels(question.options).keys()];
	return {
		questions: [
			{
				question: question.question,
				header: clip(question.roleName, HEADER_LIMIT),
				...(question.context ? { preview: question.context } : {}),
				options: labels.map((label) => ({ label, description: "" })),
				multiSelect: false,
			},
		],
	};
}

export function subagentQuestionInput(question: SubagentQuestion): SubagentQuestionInput {
	return {
		interactionId: `${SUBAGENT_QUESTION_INTERACTION_PREFIX}${question.id}`,
		kind: "subagent-question",
		childSessionId: question.childSessionId,
		questionId: question.id,
		path: [...question.path],
		question: question.question,
		...(question.options ? { options: [...question.options] } : {}),
		...(question.approval ? { approval: true as const } : {}),
		toolName: ASK_USER_QUESTION_TOOL,
		args: subagentQuestionArgs(question),
	};
}

export function pendingSubagentQuestion(
	workspaceId: string,
	rootSessionId: string,
): SubagentQuestionInput | null {
	const service = liveDelegationService(workspaceId);
	const [oldest] = service ? questionBookFor(service).awaitingUser(rootSessionId) : [];
	return oldest ? subagentQuestionInput(oldest) : null;
}

export function questionSummaries(
	service: DelegationService,
	childSessionId: string,
): SubagentQuestionSummary[] | undefined {
	const questions = questionBookFor(service).questionsOf(childSessionId);
	if (questions.length === 0) return undefined;
	return questions.map((question) => ({
		questionId: question.id,
		question: question.question.slice(0, 2000),
		...(question.options
			? { options: question.options.map((option) => option.slice(0, 200)) }
			: {}),
		...(question.context ? { context: question.context.slice(0, 4000) } : {}),
		...(question.approval ? { approval: true as const } : {}),
		path: [...question.path],
		route: question.route,
		state: question.state,
		...(question.answeredBy ? { answeredBy: question.answeredBy } : {}),
		...(question.answer !== undefined ? { answer: question.answer.slice(0, 4000) } : {}),
		...(question.overridden ? { overridden: true as const } : {}),
		askedAt: question.askedAt,
		...(question.answeredAt !== undefined ? { answeredAt: question.answeredAt } : {}),
	}));
}

export function interruptedQuestions(
	questions: SubagentQuestionSummary[] | undefined,
): SubagentQuestionSummary[] | undefined {
	return questions?.map((question) =>
		question.state === "open" || question.state === "cancelled"
			? { ...question, state: "interrupted" }
			: question,
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cardAnswer(answer: unknown, labels: ReadonlyMap<string, string>): string | undefined {
	if (!isRecord(answer)) return undefined;
	const option = (label: string) => labels.get(label) ?? label;
	const selected = Array.isArray(answer.selected)
		? answer.selected.filter((label): label is string => typeof label === "string").map(option)
		: [];
	const typed = typeof answer.answer === "string" ? answer.answer : "";
	const own = answer.kind === "option" ? option(typed) : typed;
	const notes = typeof answer.notes === "string" && answer.notes ? ` (${answer.notes})` : "";
	if (answer.kind === "discuss")
		return `The user wants to discuss this question first${notes}. Do not guess; ask again more plainly.`;
	const text = [...selected, own].filter(Boolean).join(", ");
	return text ? `${text}${notes}` : undefined;
}

export function readUserReply(
	response: unknown,
	options?: readonly string[],
): UserReply | undefined {
	if (response === null) return { decline: true };
	if (typeof response === "string")
		return response.trim() ? { answer: response.trim() } : undefined;
	if (!isRecord(response) || !Array.isArray(response.answers)) return undefined;
	if (response.cancelled === true) return { decline: true };
	const labels = optionLabels(options);
	const answer = response.answers
		.map((item) => cardAnswer(item, labels))
		.find((text) => text !== undefined);
	return answer === undefined ? { decline: true } : { answer };
}

export function respondToSubagentQuestion(
	workspaceId: string,
	sessionId: string,
	cwd: string,
	request: { questionId: string; response: unknown; override?: true },
): Promise<void> {
	return withSessionResources(workspaceId, sessionId, cwd, () => {
		const service = liveDelegationService(workspaceId);
		const book = service ? questionBookFor(service) : undefined;
		const question = book?.get(request.questionId);
		if (!book || !question || question.rootSessionId !== sessionId)
			throw new CodedError("RESOURCE_UNAVAILABLE", "Question unavailable");
		const reply = readUserReply(request.response, question.options);
		if (!reply) throw new Error("Invalid answer");
		try {
			book.respond(request.questionId, reply, request.override ? { override: true } : {});
		} catch (error) {
			if (error instanceof SubagentQuestionError)
				throw new CodedError(
					error.code === "closed" ? "QUESTION_CLOSED" : "RESOURCE_UNAVAILABLE",
					error.message,
				);
			throw error;
		}
	});
}
