import type {
	AudioContent,
	CallToolResult,
	ContentBlock,
	EmbeddedResourceContent,
	ImageContent,
	ReadResourceResult,
	ResourceLinkContent,
	TextContent,
	TextResourceContents,
} from "@earendil-works/pi-mcp";
import { arr, compile, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import type { McpContentBlockSummary, McpResultSummary } from "@thinkrail/contracts";
import { fieldsOf, keepValidFields } from "@thinkrail/shared/checkedJson";

export const MCP_SUMMARY_BYTES = 64 * 1024;
const RESOURCE_TOOLS = new Set([
	"list_mcp_resources",
	"list_mcp_resource_templates",
	"read_mcp_resource",
]);

export function isMcpResultTool(toolName: string): boolean {
	return toolName.startsWith("mcp__") || RESOURCE_TOOLS.has(toolName);
}

const open = { open: true } as const;
const optText = opt(str());

const Block = obj(
	{
		...fieldsOf<ContentBlock>()({
			type: opt(oneOf(["text", "image", "audio", "resource_link", "resource"])),
		}),
		...fieldsOf<TextContent>()({ text: optText }),
		...fieldsOf<ImageContent | AudioContent>()({ mimeType: optText }),
		...fieldsOf<ResourceLinkContent>()({ name: optText, uri: optText, mimeType: optText }),
		...fieldsOf<EmbeddedResourceContent>()({ resource: opt(unknown()) }),
	},
	open,
);
const blockFields = compile(Block);

const Resource = obj(
	fieldsOf<TextResourceContents>()({ mimeType: optText, text: optText, uri: optText }),
	open,
);
const resourceFields = compile(Resource);

const Result = obj(
	{
		...fieldsOf<CallToolResult>()({
			content: opt(arr(unknown())),
			structuredContent: opt(unknown()),
		}),
		...fieldsOf<ReadResourceResult>()({ contents: opt(arr(unknown())) }),
	},
	open,
);
const resultFields = compile(Result);

function blockSummary(value: unknown): McpContentBlockSummary | null {
	const block = keepValidFields(value, blockFields);
	if (!block) return null;
	switch (block.type) {
		case "text":
			return { kind: "text", chars: block.text?.length ?? 0 };
		case "image":
			return { kind: "image", mimeType: block.mimeType ?? "image/*" };
		case "audio":
			return { kind: "audio", mimeType: block.mimeType ?? "audio/*" };
		case "resource_link": {
			const { name, mimeType } = block;
			return {
				kind: "resource_link",
				uri: block.uri ?? "",
				...(name ? { name } : {}),
				...(mimeType ? { mimeType } : {}),
			};
		}
		case "resource":
			return resourceSummary(block.resource);
		default:
			return null;
	}
}

function resourceSummary(value: unknown): McpContentBlockSummary | null {
	const resource = keepValidFields(value, resourceFields);
	if (!resource) return null;
	const { mimeType, text: body } = resource;
	return {
		kind: "resource",
		uri: resource.uri ?? "",
		...(mimeType ? { mimeType } : {}),
		...(body !== undefined ? { chars: body.length } : {}),
	};
}

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "");

function boundedBlocks(
	all: McpContentBlockSummary[],
	budget: number,
): { kept: Pick<McpResultSummary, "blocks" | "omittedBlocks">; remaining: number } {
	const blocks: McpContentBlockSummary[] = [];
	let used = bytes([]);
	for (const block of all) {
		const size = bytes(block) + 1;
		if (used + size > budget) break;
		blocks.push(block);
		used += size;
	}
	const omitted = all.length - blocks.length;
	return {
		kept: { blocks, ...(omitted > 0 ? { omittedBlocks: omitted } : {}) },
		remaining: budget - used,
	};
}

function boundedStructured(
	value: unknown,
	budget: number,
): Pick<McpResultSummary, "structuredContent" | "structuredContentTruncated"> {
	if (value === undefined) return {};
	const json = JSON.stringify(value);
	if (json === undefined) return {};
	return Buffer.byteLength(json) <= budget
		? { structuredContent: value }
		: { structuredContentTruncated: true };
}

export function summarizeMcpResult(
	toolName: string,
	structured: unknown,
	isError: boolean,
): McpResultSummary | null {
	const fields = keepValidFields(structured, resultFields);
	if (!fields) return null;
	const flag = isError ? { isError: true } : {};
	if (toolName === "read_mcp_resource") {
		const { kept } = boundedBlocks(
			(fields.contents ?? []).flatMap((entry) => resourceSummary(entry) ?? []),
			MCP_SUMMARY_BYTES,
		);
		return { ...kept, ...flag };
	}
	if (RESOURCE_TOOLS.has(toolName))
		return { blocks: [], ...boundedStructured(structured, MCP_SUMMARY_BYTES), ...flag };
	const { kept, remaining } = boundedBlocks(
		(fields.content ?? []).flatMap((block) => blockSummary(block) ?? []),
		MCP_SUMMARY_BYTES,
	);
	return { ...kept, ...boundedStructured(fields.structuredContent, remaining), ...flag };
}
