import type { ToolInteraction, ToolRenderProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { useCallback, useMemo } from "react";
import { toast, useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { useChatActions } from "./ChatActions";
import { ExtUiPrompt } from "./ExtUiPrompt";
import { useFoldGeometry } from "./foldState";
import { type SubagentQuestionInput, useInteractionFocusScope } from "./interactionState";
import { ToolRendererBoundary } from "./ToolRendererBoundary";
import {
	DefaultToolRenderer,
	isDockedTool,
	isInteractiveTool,
	useToolRegistry,
	useToolRenderer,
} from "./toolRegistry";
import type { ExtUiDialogRequest } from "./types";

const ACCEPTING = { superseded: false, ended: false, accepting: true } as const;

export function SubagentQuestionDock({
	workspaceId,
	sessionId,
	question,
	workspaceRoot,
	onOpenFile,
}: {
	workspaceId: string;
	sessionId: string;
	question: SubagentQuestionInput;
	workspaceRoot: string | undefined;
	onOpenFile: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const registry = useToolRegistry();
	const Renderer = useToolRenderer(question.toolName);
	const actions = useChatActions();
	const focusScope = useInteractionFocusScope();
	const prepareLayoutChange = useFoldGeometry();
	const hostProtocol = useAppStore((store) => store.protocolVersion) ?? undefined;
	const { questionId, interactionId, toolName, args, path, approval } = question;
	const respond = useCallback(
		async (response: unknown) => {
			try {
				await getTransport().request("subagent.respond", {
					workspaceId,
					sessionId,
					questionId,
					response,
				});
			} catch (error) {
				toast.error(
					wsErrorCode(error) === "QUESTION_CLOSED"
						? t("chat.subagentQuestion.closed")
						: errorText(error),
					t("chat.subagentQuestion.sendFailed"),
				);
				throw error;
			}
		},
		[workspaceId, sessionId, questionId, t],
	);
	const interaction = useMemo<ToolInteraction | undefined>(
		() =>
			actions && focusScope
				? {
						state: ACCEPTING,
						respond,
						focusScope,
						prepareLayoutChange,
						focusComposer: actions.focusComposer,
						focusTranscript: actions.focusComposer,
						mayClaimFocus: () => actions.mayClaimFocus(interactionId),
						landingChord: actions.landingChord,
						hostProtocol,
						placement: "dock",
					}
				: undefined,
		[actions, focusScope, respond, prepareLayoutChange, interactionId, hostProtocol],
	);
	const prompt = useMemo<ExtUiDialogRequest>(() => {
		const title = `${t("chat.subagentQuestion.asks", { path: path.join(" › ") })}\n${question.question}`;
		return question.options && question.options.length > 0
			? { id: interactionId, sessionId, kind: "select", title, options: question.options }
			: { id: interactionId, sessionId, kind: "input", title };
	}, [t, path, question.question, question.options, interactionId, sessionId]);
	const card = isInteractiveTool(toolName, registry) && isDockedTool(toolName, registry);
	const props: ToolRenderProps = {
		toolCallId: interactionId,
		toolName,
		args,
		result: undefined,
		status: "running",
		streaming: false,
		workspaceRoot,
		onOpenFile,
		interaction,
	};
	return (
		<div
			data-testid="subagent-question-dock"
			data-question-id={questionId}
			className="flex min-h-0 flex-col"
		>
			<p
				data-testid="subagent-question-path"
				className="shrink-0 truncate px-chat-gutter py-2 text-text-muted tr-text-metadata"
			>
				{t("chat.subagentQuestion.asks", { path: path.join(" › ") })}
				{approval ? (
					<span className="text-feedback-warning">
						{" · "}
						{t("chat.subagentQuestion.approval")}
					</span>
				) : null}
			</p>
			{card ? (
				<ToolRendererBoundary
					renderer={Renderer}
					toolCallId={interactionId}
					status="running"
					streaming={false}
					fallback={
						<div data-testid="tool-renderer-fallback">
							<DefaultToolRenderer {...props} />
						</div>
					}
				>
					<Renderer {...props} />
				</ToolRendererBoundary>
			) : (
				<ExtUiPrompt
					key={interactionId}
					request={prompt}
					className="px-chat-gutter pb-8"
					onReply={(value) =>
						void respond(typeof value === "string" ? value : null).catch(() => {})
					}
				/>
			)}
		</div>
	);
}
