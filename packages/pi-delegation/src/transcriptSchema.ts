import type {
	AssistantMessageDiagnostic,
	DeferredHandle,
	ImageContent,
	JsonValue,
	SystemMessage as PiSystemMessage,
	Tool as PiTool,
	Usage as PiUsage,
	StopReason,
	TextContent,
	ThinkingContent,
	ToolCall,
	ToolReference,
} from "@earendil-works/pi-ai";
import type { SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import {
	arr,
	bool,
	compile,
	lit,
	map,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	type Properties,
	type Schema,
	str,
	union,
	unknown,
	unsafe,
} from "@earendil-works/pi-schema";

const open = { open: true } as const;

const objectOf =
	<T>() =>
	<const P extends Properties>(fields: P & Record<Exclude<keyof P, keyof T>, never>) =>
		obj<P>(fields, open);

const name = str({ minLength: 1 });
const optText = opt(str());
const optFlag = opt(bool());
const optNumber = opt(num());
const json = unsafe<JsonValue>(unknown());

type InFile<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

const oneOfAll =
	<T extends string>() =>
	<const V extends readonly T[]>(values: [T] extends [V[number]] ? V : never) =>
		oneOf(values);

const costKeys = { input: num(), output: num(), cacheRead: num(), cacheWrite: num(), total: num() };
const Usage = objectOf<PiUsage>()({
	input: num(),
	output: num(),
	cacheRead: num(),
	cacheWrite: num(),
	totalTokens: num(),
	cost: objectOf<PiUsage["cost"]>()(costKeys),
	cacheWrite1h: optNumber,
	reasoning: optNumber,
});
const optUsage = opt(Usage);

const TextBlock = objectOf<TextContent>()({
	type: lit("text"),
	text: str(),
	textSignature: optText,
});
const ThinkingBlock = objectOf<ThinkingContent>()({
	type: lit("thinking"),
	thinking: str(),
	thinkingSignature: optText,
	redacted: optFlag,
});
const ImageBlock = objectOf<ImageContent>()({ type: lit("image"), data: str(), mimeType: name });
const ToolCallBlock = objectOf<ToolCall>()({
	type: lit("toolCall"),
	id: name,
	name,
	arguments: map(json),
	thoughtSignature: optText,
	namespace: optText,
});

const ChatContent = arr(union([TextBlock, ImageBlock]));
const TextOrChat = union([str(), ChatContent]);
const AssistantContent = arr(union([TextBlock, ThinkingBlock, ToolCallBlock]));
const TextOrAssistant = union([str(), AssistantContent]);

export const textOrChatContent = compile(TextOrChat);
export const textOrAssistantContent = compile(TextOrAssistant);

const Tool: Schema<PiTool> = objectOf<PiTool>()({
	name,
	description: str(),
	parameters: map(unknown()),
	constrainedSampling: opt(
		unsafe<NonNullable<PiTool["constrainedSampling"]>>(union([lit(false), map(unknown())])),
	),
});

const timestamp = num();
const SystemMessage: Schema<PiSystemMessage> = objectOf<PiSystemMessage>()({
	role: lit("system"),
	timestamp,
	content: union([str(), arr(TextBlock)]),
	sections: opt(map(nullable(str()))),
	toolsAdded: opt(arr(Tool)),
	toolsRemoved: opt(arr(objectOf<ToolReference>()({ name }))),
});

type AgentMessage = Extract<SessionEntry, { type: "message" }>["message"];
type MessageOf<Role> = Extract<AgentMessage, { role: Role }>;
type EntryOf<Type> = Extract<SessionEntry, { type: Type }>;

const BashInFile: Schema<InFile<MessageOf<"bashExecution">, "exitCode">> = objectOf<
	MessageOf<"bashExecution">
>()({
	role: lit("bashExecution"),
	timestamp,
	command: str(),
	output: str(),
	exitCode: optNumber,
	cancelled: bool(),
	truncated: bool(),
});

const messages: { [Role in AgentMessage["role"]]: Schema<MessageOf<Role>> } = {
	system: SystemMessage,
	bashExecution: unsafe(BashInFile),
	user: objectOf<MessageOf<"user">>()({ role: lit("user"), timestamp, content: TextOrChat }),
	toolResult: objectOf<MessageOf<"toolResult">>()({
		role: lit("toolResult"),
		timestamp,
		toolCallId: name,
		toolName: name,
		content: ChatContent,
		isError: bool(),
		usage: optUsage,
	}),
	custom: objectOf<MessageOf<"custom">>()({
		role: lit("custom"),
		timestamp,
		customType: name,
		content: TextOrChat,
		display: bool(),
	}),
	branchSummary: objectOf<MessageOf<"branchSummary">>()({
		role: lit("branchSummary"),
		timestamp,
		summary: str(),
		fromId: name,
	}),
	compactionSummary: objectOf<MessageOf<"compactionSummary">>()({
		role: lit("compactionSummary"),
		timestamp,
		summary: str(),
		tokensBefore: num(),
	}),
	assistant: objectOf<MessageOf<"assistant">>()({
		role: lit("assistant"),
		timestamp,
		content: AssistantContent,
		api: name,
		provider: name,
		model: name,
		stopReason: oneOfAll<StopReason>()([
			"pending",
			"stop",
			"length",
			"toolUse",
			"error",
			"aborted",
			"deferred",
		]),
		usage: Usage,
		responseModel: optText,
		responseId: optText,
		providerThinkingLevel: optText,
		errorMessage: optText,
		rawStopReason: optText,
		endTurn: optFlag,
		diagnostics: opt(arr(unsafe<AssistantMessageDiagnostic>(unknown()))),
		deferred: opt(
			objectOf<DeferredHandle>()({
				provider: name,
				modelId: name,
				api: name,
				id: name,
				expiresAt: optNumber,
				pollAfterMs: optNumber,
			}),
		),
	}),
};
const Message: Schema<AgentMessage> = union(Object.values(messages));

const Base = { id: name, timestamp: str(), parentId: nullable(name) };
const fromHook = optFlag;

const LabelInFile: Schema<InFile<EntryOf<"label">, "label">> = objectOf<EntryOf<"label">>()({
	...Base,
	type: lit("label"),
	targetId: name,
	label: optText,
});

const entries: { [Type in SessionEntry["type"]]: Schema<EntryOf<Type>> } = {
	message: objectOf<EntryOf<"message">>()({ ...Base, type: lit("message"), message: Message }),
	model_change: objectOf<EntryOf<"model_change">>()({
		...Base,
		type: lit("model_change"),
		provider: name,
		modelId: name,
	}),
	thinking_level_change: objectOf<EntryOf<"thinking_level_change">>()({
		...Base,
		type: lit("thinking_level_change"),
		thinkingLevel: oneOf(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
	}),
	usage: objectOf<EntryOf<"usage">>()({
		...Base,
		type: lit("usage"),
		kind: name,
		provider: name,
		model: name,
		usage: Usage,
		note: optText,
	}),
	compaction: objectOf<EntryOf<"compaction">>()({
		...Base,
		type: lit("compaction"),
		summary: str(),
		firstKeptEntryId: name,
		tokensBefore: num(),
		usage: optUsage,
		fromHook,
		systemMessage: opt(SystemMessage),
	}),
	branch_summary: objectOf<EntryOf<"branch_summary">>()({
		...Base,
		type: lit("branch_summary"),
		summary: str(),
		fromId: name,
		usage: optUsage,
		fromHook,
	}),
	label: unsafe(LabelInFile),
	session_info: objectOf<EntryOf<"session_info">>()({
		...Base,
		type: lit("session_info"),
		name: optText,
	}),
	custom: objectOf<EntryOf<"custom">>()({ ...Base, type: lit("custom"), customType: name }),
	custom_message: objectOf<EntryOf<"custom_message">>()({
		...Base,
		type: lit("custom_message"),
		customType: name,
		content: TextOrChat,
		display: bool(),
	}),
	context_edit: objectOf<EntryOf<"context_edit">>()({
		...Base,
		type: lit("context_edit"),
		targetId: name,
		replacement: nullable(obj({ content: union([TextOrChat, AssistantContent]) }, open)),
	}),
};
const Entry: Schema<SessionEntry> = union(Object.values(entries));

export const transcriptEntry = compile(Entry);

const Header: Schema<SessionHeader> = objectOf<SessionHeader>()({
	type: lit("session"),
	version: lit(3),
	id: name,
	cwd: str(),
	timestamp: str(),
	parentSession: optText,
});

export const transcriptHeader = compile(Header);
