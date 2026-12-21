import { randomUUID } from "node:crypto";
import type { DelegationService } from "pi-delegation";
import { isNodeProfile } from "./profile";

export const SUBAGENT_QUESTION_MESSAGE = "subagent-question";
export const MAX_QUESTION_OPTIONS = 4;

export type QuestionRoute = "parent" | "user";
export type QuestionState = "open" | "answered" | "declined" | "cancelled";
export type QuestionAnswerer = "parent" | "user";

export interface QuestionAsk {
	question: string;
	options?: readonly string[];
	context?: string;
	approval?: boolean;
}

/** A child's question as the book holds it; `path` is the asker's lineage below the chat, role names outermost first. */
export interface SubagentQuestion {
	readonly id: string;
	readonly childSessionId: string;
	readonly rootSessionId: string;
	readonly roleName: string;
	readonly path: readonly string[];
	readonly question: string;
	readonly options?: readonly string[];
	readonly context?: string;
	readonly approval: boolean;
	readonly route: QuestionRoute;
	readonly holderSessionId?: string;
	readonly state: QuestionState;
	readonly answeredBy?: QuestionAnswerer;
	readonly answer?: string;
	readonly overridden?: boolean;
	readonly askedAt: number;
	readonly answeredAt?: number;
}

export type SubagentQuestionDetails = {
	kind: "question" | "override";
	questionId: string;
	childSessionId: string;
	roleName: string;
	path: readonly string[];
	question: string;
	options?: readonly string[];
	context?: string;
	approval?: true;
	answer?: string;
	delivery?: "wake" | "run" | "appended";
};

export type ParentReply = { answer: string } | { forward: true } | { decline: string };
export type UserReply = { answer: string } | { decline: true };

export interface UserChannel {
	ask(question: SubagentQuestion): boolean;
}

export interface QuestionHolder {
	receive(question: SubagentQuestion): boolean;
	overridden(question: SubagentQuestion): void;
	askUser?(question: SubagentQuestion, signal: AbortSignal): Promise<UserReply | undefined>;
}

export type QuestionErrorCode = "closed" | "unknown";

export class SubagentQuestionError extends Error {
	readonly code: QuestionErrorCode;

	constructor(code: QuestionErrorCode, message: string) {
		super(message);
		this.name = "SubagentQuestionError";
		this.code = code;
	}
}

const ASSUME = "Proceed on your best assumptions and state them in your report.";
export const NO_ANSWER_TEXT = `No answer; proceed on assumptions and say so in your report.`;

interface Entry {
	question: SubagentQuestion;
	via?: "channel" | "dialog" | undefined;
	answeredHolder?: string;
	dialog?: AbortController | undefined;
	settle?: ((text: string) => void) | undefined;
}

type QuestionPatch = Partial<Omit<SubagentQuestion, "holderSessionId">> & {
	holderSessionId?: string | undefined;
};

/** Where a question from a session that is not a delegation child (a peer chat) goes up to. */
export interface QuestionOrigin {
	parentSessionId: string;
	roleName: string;
}

export interface QuestionBook {
	ask(
		childSessionId: string,
		ask: QuestionAsk,
		route: QuestionRoute,
		signal: AbortSignal,
		origin?: QuestionOrigin,
	): Promise<string>;
	answer(questionId: string, holderSessionId: string, reply: ParentReply): string;
	respond(questionId: string, reply: UserReply, options?: { override?: boolean }): void;
	forwardFrom(holderSessionId: string, questionId: string): void;
	attachHolder(sessionId: string, holder: QuestionHolder): () => void;
	setUserChannel(channel: UserChannel | undefined): void;
	get(questionId: string): SubagentQuestion | undefined;
	questionsOf(childSessionId: string): SubagentQuestion[];
	awaitingUser(rootSessionId: string): SubagentQuestion[];
	inSubtree(questionId: string, sessionId: string): boolean;
	watchWaiting(childSessionId: string, onChange: (waiting: boolean) => void): () => void;
	subscribe(listener: (question: SubagentQuestion) => void): () => void;
}

const CLOSED_LIMIT = 512;

function optionsText(options: readonly string[] | undefined): string {
	return options && options.length > 0
		? `\nOptions: ${options.map((option, index) => `${index + 1}. ${option}`).join("  ")}`
		: "";
}

export function questionText(question: SubagentQuestion): string {
	const who = question.path.join(" › ");
	const context = question.context ? `\nContext: ${question.context}` : "";
	const approval = question.approval
		? `\nThis asks for the user's approval: you cannot grant it. Forward it (forward: true) or decline it.`
		: "";
	return `Subagent "${question.roleName}" (${question.childSessionId}${who ? `, ${who}` : ""}) asks you [question_id ${question.id}]:\n${question.question}${optionsText(question.options)}${context}${approval}\nIt waits for your reply: call answer_subagent with this question_id and one of answer, forward: true (pass it on to whoever you would ask) or decline: "<reason>".`;
}

export function overrideText(question: SubagentQuestion): string {
	return `The user overrode your answer to the question of subagent "${question.roleName}" (${question.childSessionId}): "${question.question}". The user's answer: ${question.answer ?? ""}. It has already finished: resume it with Agent({ resume: "${question.childSessionId}", task }) if this changes its work.`;
}

function createQuestionBook(service: DelegationService): QuestionBook {
	const entries = new Map<string, Entry>();
	const holders = new Map<string, QuestionHolder>();
	const listeners = new Set<(question: SubagentQuestion) => void>();
	let channel: UserChannel | undefined;

	const changed = (entry: Entry) => {
		for (const listener of [...listeners]) {
			try {
				listener(entry.question);
			} catch {}
		}
	};

	const update = (entry: Entry, patch: QuestionPatch) => {
		const { holderSessionId, ...rest } = { ...entry.question, ...patch };
		entry.question = Object.freeze({
			...rest,
			...(holderSessionId !== undefined ? { holderSessionId } : {}),
		});
		changed(entry);
	};

	const prune = () => {
		let closed = [...entries.values()].filter((entry) => entry.question.state !== "open").length;
		for (const [id, entry] of entries) {
			if (closed <= CLOSED_LIMIT) return;
			if (entry.question.state === "open") continue;
			entries.delete(id);
			closed--;
		}
	};

	const close = (entry: Entry, patch: QuestionPatch, text: string) => {
		const settle = entry.settle;
		entry.settle = undefined;
		entry.dialog?.abort();
		entry.dialog = undefined;
		update(entry, patch);
		settle?.(text);
		prune();
	};

	const noAnswer = (entry: Entry) =>
		close(
			entry,
			{ state: "declined", route: entry.question.route, holderSessionId: undefined },
			NO_ANSWER_TEXT,
		);

	const lineage = (childSessionId: string) => {
		const path: string[] = [];
		let rootSessionId = childSessionId;
		const seen = new Set<string>();
		for (let id: string | undefined = childSessionId; id !== undefined && !seen.has(id); ) {
			seen.add(id);
			const child = service.findChild(id);
			if (!child) break;
			path.unshift(child.record.info.roleName ?? "subagent");
			rootSessionId = child.record.rootSessionId;
			id = child.record.parentSessionId;
		}
		return { path, rootSessionId };
	};

	const answerUser = (entry: Entry, reply: UserReply) => {
		if (entry.question.state !== "open") return;
		if ("decline" in reply)
			close(
				entry,
				{ state: "declined", answeredBy: "user", answeredAt: Date.now() },
				`The user declined to answer. ${ASSUME}`,
			);
		else
			close(
				entry,
				{ state: "answered", answeredBy: "user", answer: reply.answer, answeredAt: Date.now() },
				`The user answered: ${reply.answer}`,
			);
	};

	const toUser = (entry: Entry) => {
		update(entry, { route: "user", holderSessionId: undefined });
		if (entry.question.state !== "open") return;
		entry.via = "channel";
		if (channel?.ask(entry.question)) {
			changed(entry);
			return;
		}
		entry.via = undefined;
		const root = holders.get(entry.question.rootSessionId);
		if (!root?.askUser) return noAnswer(entry);
		entry.via = "dialog";
		const dialog = new AbortController();
		entry.dialog = dialog;
		changed(entry);
		void root.askUser(entry.question, dialog.signal).then(
			(reply) => {
				if (dialog.signal.aborted) return;
				if (reply === undefined) noAnswer(entry);
				else answerUser(entry, reply);
			},
			() => {
				if (!dialog.signal.aborted) noAnswer(entry);
			},
		);
	};

	const toHolder = (entry: Entry, sessionId: string): void => {
		const holder = holders.get(sessionId);
		if (holder) {
			update(entry, { route: "parent", holderSessionId: sessionId });
			if (entry.question.state !== "open" || holder.receive(entry.question)) return;
		}
		routeUp(entry, sessionId);
	};

	const routeUp = (entry: Entry, fromSessionId: string): void => {
		const node = service.findChild(fromSessionId);
		const profile = node?.record.info.profile;
		const ask = !node ? "user" : isNodeProfile(profile) ? profile.ask : "none";
		if (ask === "user") toUser(entry);
		else if (ask === "parent" && node) toHolder(entry, node.record.parentSessionId);
		else noAnswer(entry);
	};

	const openHeldBy = (questionId: string, holderSessionId: string) => {
		const entry = entries.get(questionId);
		return entry?.question.state === "open" &&
			entry.question.route === "parent" &&
			entry.question.holderSessionId === holderSessionId
			? entry
			: undefined;
	};

	const closedText = (entry: Entry | undefined, questionId: string): string => {
		const question = entry?.question;
		if (!question) return `Unknown question ${questionId}: it is not waiting for your answer.`;
		if (question.state === "answered" && question.answeredBy === "user")
			return `The user already answered this question: ${question.answer ?? ""}. Do not answer it again.`;
		if (question.state === "open")
			return `Question ${questionId} is no longer yours to answer: it went to ${question.route === "user" ? "the user" : "another agent"}.`;
		return `Question ${questionId} is closed (${question.state}); there is nothing to answer.`;
	};

	return {
		ask(childSessionId, ask, route, signal, origin) {
			const { path, rootSessionId } = origin
				? { path: [origin.roleName], rootSessionId: origin.parentSessionId }
				: lineage(childSessionId);
			const id = `q_${randomUUID()}`;
			const question: SubagentQuestion = Object.freeze({
				id,
				childSessionId,
				rootSessionId,
				roleName: path.at(-1) ?? "subagent",
				path,
				question: ask.question,
				...(ask.options && ask.options.length > 0 ? { options: [...ask.options] } : {}),
				...(ask.context ? { context: ask.context } : {}),
				approval: ask.approval === true,
				route,
				state: "open",
				askedAt: Date.now(),
			});
			const entry: Entry = { question };
			entries.set(id, entry);
			return new Promise<string>((resolve, reject) => {
				const onAbort = () => {
					if (entry.question.state !== "open") return;
					entry.settle = undefined;
					close(entry, { state: "cancelled" }, "");
					reject(new Error("Question cancelled because the run was stopped"));
				};
				entry.settle = (text) => {
					signal.removeEventListener("abort", onAbort);
					resolve(text);
				};
				if (signal.aborted) return onAbort();
				signal.addEventListener("abort", onAbort, { once: true });
				changed(entry);
				if (route === "user") toUser(entry);
				else {
					const parent =
						origin?.parentSessionId ?? service.findChild(childSessionId)?.record.parentSessionId;
					if (parent === undefined) noAnswer(entry);
					else toHolder(entry, parent);
				}
			});
		},
		answer(questionId, holderSessionId, reply) {
			const entry = openHeldBy(questionId, holderSessionId);
			if (!entry) throw new Error(closedText(entries.get(questionId), questionId));
			const question = entry.question;
			if ("forward" in reply) {
				const node = service.findChild(holderSessionId);
				const profile = node?.record.info.profile;
				const ask = !node ? "user" : isNodeProfile(profile) ? profile.ask : "none";
				if (ask === "none")
					throw new Error(
						"Refused: you cannot forward questions (your ask setting is none). Answer it or decline it; do not retry the forward.",
					);
				routeUp(entry, holderSessionId);
				return ask === "user"
					? `Forwarded to the user; their answer goes straight to "${question.roleName}".`
					: `Forwarded to your parent; the answer goes straight to "${question.roleName}".`;
			}
			if ("decline" in reply) {
				const reason = reply.decline.trim();
				close(
					entry,
					{ state: "declined", answeredBy: "parent", answeredAt: Date.now() },
					`Your parent declined to answer${reason ? `: ${reason}` : ""}. ${ASSUME}`,
				);
				return `Declined; "${question.roleName}" continues on its own assumptions.`;
			}
			if (question.approval)
				throw new Error(
					"Refused: this question asks for the user's approval, which you cannot give. Forward it (forward: true) or decline it; do not answer it yourself.",
				);
			entry.answeredHolder = holderSessionId;
			close(
				entry,
				{ state: "answered", answeredBy: "parent", answer: reply.answer, answeredAt: Date.now() },
				`Your parent answered: ${reply.answer}`,
			);
			return `Answered; "${question.roleName}" continues with your answer.`;
		},
		respond(questionId, reply, options = {}) {
			const entry = entries.get(questionId);
			if (!entry) throw new SubagentQuestionError("unknown", `Unknown question ${questionId}`);
			const question = entry.question;
			if (question.state === "open") return answerUser(entry, reply);
			if (
				options.override !== true ||
				"decline" in reply ||
				question.state !== "answered" ||
				question.answeredBy !== "parent"
			)
				throw new SubagentQuestionError("closed", `Question ${questionId} is closed`);
			update(entry, {
				answeredBy: "user",
				answer: reply.answer,
				overridden: true,
				answeredAt: Date.now(),
			});
			const child = service.findChild(question.childSessionId);
			const running = child?.snapshot?.status === "running";
			if (child && running)
				void child
					.steer(
						`The user overrides your parent's answer to your question "${question.question}". The user's answer: ${reply.answer}. Continue with it instead.`,
					)
					.catch(() => {});
			const holder = entry.answeredHolder ? holders.get(entry.answeredHolder) : undefined;
			if (!running) holder?.overridden(entry.question);
		},
		forwardFrom(holderSessionId, questionId) {
			const entry = openHeldBy(questionId, holderSessionId);
			if (entry) routeUp(entry, holderSessionId);
		},
		attachHolder(sessionId, holder) {
			holders.set(sessionId, holder);
			return () => {
				if (holders.get(sessionId) === holder) holders.delete(sessionId);
			};
		},
		setUserChannel(next) {
			channel = next;
		},
		get: (questionId) => entries.get(questionId)?.question,
		questionsOf: (childSessionId) =>
			[...entries.values()]
				.map((entry) => entry.question)
				.filter((question) => question.childSessionId === childSessionId),
		awaitingUser: (rootSessionId) =>
			[...entries.values()]
				.filter(
					(entry) =>
						entry.via === "channel" &&
						entry.question.state === "open" &&
						entry.question.route === "user" &&
						entry.question.rootSessionId === rootSessionId,
				)
				.map((entry) => entry.question),
		inSubtree(questionId, sessionId) {
			const seen = new Set<string>();
			for (
				let id: string | undefined = entries.get(questionId)?.question.childSessionId;
				id !== undefined && !seen.has(id);
			) {
				if (id === sessionId) return true;
				seen.add(id);
				id = service.findChild(id)?.record.parentSessionId;
			}
			return false;
		},
		watchWaiting(childSessionId, onChange) {
			const waiting = () =>
				[...entries.values()].some(
					(entry) =>
						entry.question.childSessionId === childSessionId && entry.question.state === "open",
				);
			let last = waiting();
			if (last) onChange(true);
			const listener = (question: SubagentQuestion) => {
				if (question.childSessionId !== childSessionId) return;
				const now = waiting();
				if (now === last) return;
				last = now;
				onChange(now);
			};
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

const books = new WeakMap<DelegationService, QuestionBook>();

export function questionBookFor(service: DelegationService): QuestionBook {
	let book = books.get(service);
	if (!book) {
		book = createQuestionBook(service);
		books.set(service, book);
	}
	return book;
}

export function questionDetails(
	question: SubagentQuestion,
	kind: SubagentQuestionDetails["kind"],
): SubagentQuestionDetails {
	return {
		kind,
		questionId: question.id,
		childSessionId: question.childSessionId,
		roleName: question.roleName,
		path: question.path,
		question: question.question,
		...(question.options ? { options: question.options } : {}),
		...(question.context ? { context: question.context } : {}),
		...(question.approval ? { approval: true as const } : {}),
		...(kind === "override" && question.answer !== undefined ? { answer: question.answer } : {}),
	};
}
