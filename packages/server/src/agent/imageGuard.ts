import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	ACCEPTED_IMAGE_TYPES,
	type AgentMessage,
	IMAGE_MAX_BASE64_BYTES,
} from "@thinkrail/contracts";
import { type Dimensions, imageDimensions } from "../images";

export const SINGLE_IMAGE_EDGE_LIMIT = 8000;
export const MANY_IMAGE_EDGE_LIMIT = 2000;
export const MANY_IMAGE_THRESHOLD = 20;
export const CONTEXT_IMAGE_BASE64_BUDGET = 24 * 1024 * 1024;
export const ANTHROPIC_IMAGE_COUNT_FALLBACK = 100;
const IMAGE_COUNT_TRIM_FRACTION = 5;

type ContentBlock = { type: string } & Record<string, unknown>;

const isImageBlock = (block: ContentBlock): block is ContentBlock & { data: string } =>
	block.type === "image" && typeof block.data === "string";

const REMOVAL_HINT = "ask the user to re-attach a smaller version if it is still needed";

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
const mbLimit = (bytes: number) => `${bytes / (1024 * 1024)}MB`;

const blocksOf = (m: AgentMessage): ContentBlock[] | undefined => {
	const content = (m as { content?: unknown }).content;
	return Array.isArray(content) ? (content as ContentBlock[]) : undefined;
};

type ImageOccurrence = { message: number; block: number; image: ContentBlock & { data: string } };

export function guardImages(
	messages: AgentMessage[],
	rules: { providerCaps: boolean; countLimit?: number | undefined },
): AgentMessage[] | undefined {
	const occurrences: ImageOccurrence[] = [];
	messages.forEach((message, messageIndex) => {
		blocksOf(message)?.forEach((block, blockIndex) => {
			if (isImageBlock(block))
				occurrences.push({ message: messageIndex, block: blockIndex, image: block });
		});
	});
	if (occurrences.length === 0) return undefined;

	const sniffed = new Map<ContentBlock, Dimensions | undefined>();
	const dimensions = (image: ContentBlock & { data: string }) => {
		if (!sniffed.has(image)) sniffed.set(image, imageDimensions(image.data));
		return sniffed.get(image);
	};
	const notes = new Map<ImageOccurrence, string>();
	const surviving = () => occurrences.filter((occurrence) => !notes.has(occurrence));

	if (rules.providerCaps) {
		for (const occurrence of occurrences) {
			const note = singleImageNote(occurrence.image, dimensions);
			if (note) notes.set(occurrence, note);
		}
	}

	if (rules.countLimit !== undefined) {
		const candidates = surviving();
		const excess = candidates.length - rules.countLimit;
		if (excess > 0) {
			const step = Math.max(1, Math.floor(rules.countLimit / IMAGE_COUNT_TRIM_FRACTION));
			const note = `[older image omitted: the model accepts at most ${rules.countLimit} ${rules.countLimit === 1 ? "image" : "images"} per request, so the newest ones are kept — re-attach it if it is still needed]`;
			for (const occurrence of candidates.slice(0, Math.ceil(excess / step) * step))
				notes.set(occurrence, note);
		}
	}

	if (rules.providerCaps) {
		let remaining = surviving().length;
		if (remaining > MANY_IMAGE_THRESHOLD) {
			const longEdge = ({ image }: ImageOccurrence) => {
				const d = dimensions(image);
				return d ? Math.max(d.width, d.height) : 0;
			};
			const strictViolators = surviving()
				.filter((occurrence) => longEdge(occurrence) > MANY_IMAGE_EDGE_LIMIT)
				.sort((a, b) => longEdge(b) - longEdge(a));
			for (const occurrence of strictViolators) {
				if (remaining <= MANY_IMAGE_THRESHOLD) break;
				const d = dimensions(occurrence.image);
				notes.set(
					occurrence,
					`[image removed: ${d?.width}×${d?.height} exceeds the provider's ${MANY_IMAGE_EDGE_LIMIT}px image-dimension limit for requests carrying more than ${MANY_IMAGE_THRESHOLD} images — ${REMOVAL_HINT}]`,
				);
				remaining--;
			}
		}

		const survivors = surviving();
		let totalBytes = survivors.reduce((sum, { image }) => sum + image.data.length, 0);
		if (totalBytes > CONTEXT_IMAGE_BASE64_BUDGET) {
			const bySize = [...survivors].sort((a, b) => b.image.data.length - a.image.data.length);
			for (const occurrence of bySize) {
				if (totalBytes <= CONTEXT_IMAGE_BASE64_BUDGET) break;
				notes.set(
					occurrence,
					`[image removed: ${mb(occurrence.image.data.length)} of base64 pushed the request's total image payload over the ${mbLimit(CONTEXT_IMAGE_BASE64_BUDGET)} budget (the provider caps the whole request) — ${REMOVAL_HINT}]`,
				);
				totalBytes -= occurrence.image.data.length;
			}
		}
	}
	if (notes.size === 0) return undefined;

	const guarded = [...messages];
	const contents = new Map<number, ContentBlock[]>();
	for (const [occurrence, text] of notes) {
		const message = messages[occurrence.message];
		if (!message) continue;
		let content = contents.get(occurrence.message);
		if (!content) {
			content = [...(blocksOf(message) ?? [])];
			contents.set(occurrence.message, content);
		}
		content[occurrence.block] = { type: "text", text };
	}
	for (const [index, content] of contents)
		guarded[index] = Object.assign({}, messages[index], { content });
	return guarded;
}

function singleImageNote(
	image: ContentBlock & { data: string },
	dimensions: (image: ContentBlock & { data: string }) => Dimensions | undefined,
): string | undefined {
	const mimeType = (image as { mimeType?: unknown }).mimeType;
	if (typeof mimeType === "string" && !ACCEPTED_IMAGE_TYPES.includes(mimeType))
		return `[image removed: media type ${mimeType} is not supported by the provider (accepted: ${ACCEPTED_IMAGE_TYPES.join(", ")}) — ${REMOVAL_HINT}]`;
	if (image.data.length > IMAGE_MAX_BASE64_BYTES)
		return `[image removed: ${mb(image.data.length)} of base64 exceeds the provider's ${mbLimit(IMAGE_MAX_BASE64_BYTES)} image payload limit — ${REMOVAL_HINT}]`;
	const d = dimensions(image);
	if (d && (d.width > SINGLE_IMAGE_EDGE_LIMIT || d.height > SINGLE_IMAGE_EDGE_LIMIT))
		return `[image removed: ${d.width}×${d.height} exceeds the provider's ${SINGLE_IMAGE_EDGE_LIMIT}px image-dimension limit — ${REMOVAL_HINT}]`;
	return undefined;
}

export function isAnthropicFamilyModel(
	model: { api?: string; provider?: string; id?: string } | undefined,
): boolean {
	if (!model) return false;
	if (model.provider === "anthropic" || model.api === "anthropic-messages") return true;
	return /claude/i.test(model.id ?? "");
}

export function oversizedImageGuard(pi: ExtensionAPI): void {
	pi.on("context", (event, ctx) => {
		const providerCaps = isAnthropicFamilyModel(ctx.model);
		const declared = ctx.model?.inputLimits?.images?.maxPerRequest;
		const countLimit =
			typeof declared === "number" && Number.isSafeInteger(declared) && declared > 0
				? declared
				: providerCaps
					? ANTHROPIC_IMAGE_COUNT_FALLBACK
					: undefined;
		if (!providerCaps && countLimit === undefined) return undefined;
		const messages = guardImages(event.messages, { providerCaps, countLimit });
		return messages ? { messages } : undefined;
	});
}
