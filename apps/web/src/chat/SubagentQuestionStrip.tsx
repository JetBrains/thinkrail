import { RiQuestionLine } from "@remixicon/react";
import type { SubagentQuestionSummary } from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { Input } from "@thinkrail/ui/input";
import { cn } from "@thinkrail/ui/utils";
import { type FormEvent, useState } from "react";
import { toast } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { showChatTab } from "./resourceTabs";

export function questionStatus(t: Translator, question: SubagentQuestionSummary): string {
	const answer = question.answer ?? "";
	switch (question.state) {
		case "open":
			return question.route === "user"
				? t("chat.subagentQuestion.waitingYou")
				: t("chat.subagentQuestion.waitingParent");
		case "answered":
			if (question.overridden) return t("chat.subagentQuestion.overridden", { answer });
			return question.answeredBy === "user"
				? t("chat.subagentQuestion.answeredYou", { answer })
				: t("chat.subagentQuestion.answeredParent", { answer });
		case "declined":
			if (question.answeredBy === "parent") return t("chat.subagentQuestion.declinedParent");
			if (question.answeredBy === "user") return t("chat.subagentQuestion.declinedYou");
			return t("chat.subagentQuestion.noAnswer");
		case "cancelled":
			return t("chat.subagentQuestion.cancelled");
		case "interrupted":
			return t("chat.subagentQuestion.interrupted");
	}
}

function QuestionLine({
	workspaceId,
	sessionId,
	question,
}: {
	workspaceId: string;
	sessionId: string;
	question: SubagentQuestionSummary;
}) {
	const t = useT();
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState("");
	const [pending, setPending] = useState(false);
	const override = question.state === "answered" && question.answeredBy === "parent";
	const answerFirst = question.state === "open" && question.route === "parent";
	const inChat = question.state === "open" && question.route === "user";
	const waiting = question.state === "open";
	const send = async (event: FormEvent) => {
		event.preventDefault();
		const answer = text.trim();
		if (!answer || pending) return;
		setPending(true);
		const sent = await getTransport()
			.request("subagent.respond", {
				workspaceId,
				sessionId,
				questionId: question.questionId,
				response: answer,
				...(override ? { override: true as const } : {}),
			})
			.then(
				() => true,
				(error: unknown) => {
					toast.error(
						wsErrorCode(error) === "QUESTION_CLOSED"
							? t("chat.subagentQuestion.closed")
							: errorText(error),
						t("chat.subagentQuestion.sendFailed"),
					);
					return false;
				},
			);
		setPending(false);
		if (!sent) return;
		setEditing(false);
		setText("");
	};
	return (
		<div
			data-testid="subagent-question"
			data-question-id={question.questionId}
			data-state={question.state}
			data-route={question.route}
			className="flex min-w-0 flex-col gap-4"
		>
			<div className="flex min-w-0 items-start gap-6">
				<RiQuestionLine
					aria-hidden
					className={cn(
						"mt-2 size-14 shrink-0",
						waiting ? "text-feedback-warning" : "text-text-muted",
					)}
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-2">
					<p className="break-words text-text-default tr-text-ui">{question.question}</p>
					<p
						data-testid="subagent-question-status"
						className={cn(
							"break-words tr-text-metadata",
							inChat ? "text-feedback-warning" : "text-text-muted",
						)}
					>
						{questionStatus(t, question)}
					</p>
				</div>
				{override || answerFirst ? (
					<Button
						variant="outline"
						size="s"
						data-testid="subagent-question-override"
						aria-expanded={editing}
						onClick={() => setEditing((open) => !open)}
					>
						{override ? t("chat.subagentQuestion.override") : t("chat.subagentQuestion.answer")}
					</Button>
				) : null}
				{inChat ? (
					<Button
						variant="soft-primary"
						size="s"
						data-testid="subagent-question-in-chat"
						onClick={() => showChatTab(workspaceId, sessionId)}
					>
						{t("chat.subagentQuestion.answerInChat")}
					</Button>
				) : null}
			</div>
			{editing ? (
				<form className="flex min-w-0 items-center gap-6 pl-24" onSubmit={send}>
					<Input
						size="m"
						autoFocus
						value={text}
						data-testid="subagent-question-input"
						aria-label={
							override
								? t("chat.subagentQuestion.overridePlaceholder")
								: t("chat.subagentQuestion.placeholder")
						}
						placeholder={
							override
								? t("chat.subagentQuestion.overridePlaceholder")
								: t("chat.subagentQuestion.placeholder")
						}
						onChange={(event) => setText(event.target.value)}
						className="min-w-0 flex-1"
					/>
					<Button
						type="submit"
						size="s"
						variant="primary"
						data-testid="subagent-question-send"
						disabled={!text.trim() || pending}
						loading={pending}
					>
						{t("chat.subagentQuestion.send")}
					</Button>
				</form>
			) : null}
		</div>
	);
}

export function SubagentQuestionStrip({
	workspaceId,
	sessionId,
	questions,
}: {
	workspaceId: string;
	sessionId: string;
	questions: readonly SubagentQuestionSummary[];
}) {
	const t = useT();
	if (questions.length === 0) return null;
	return (
		<section
			aria-label={t("chat.subagentQuestion.strip")}
			data-testid="subagent-question-strip"
			className="flex shrink-0 flex-col gap-8 rounded-sm border border-border-muted bg-container-elevated-bg p-8"
		>
			{questions.map((question) => (
				<QuestionLine
					key={question.questionId}
					workspaceId={workspaceId}
					sessionId={sessionId}
					question={question}
				/>
			))}
		</section>
	);
}
