import { describe, expect, test } from "bun:test";
import {
	type AgentMessage,
	type ImageContent,
	REQUEST_IMAGE_BASE64_BUDGET,
} from "@thinkrail/contracts";
import { imageDimensions } from "../images";
import {
	ANTHROPIC_IMAGE_COUNT_FALLBACK,
	CONTEXT_IMAGE_BASE64_BUDGET,
	guardImages,
	isAnthropicFamilyModel,
	MANY_IMAGE_EDGE_LIMIT,
	MANY_IMAGE_THRESHOLD,
	oversizedImageGuard,
	SINGLE_IMAGE_EDGE_LIMIT,
} from "./imageGuard";

const guardOversizedImages = (messages: AgentMessage[]) =>
	guardImages(messages, { providerCaps: true });

function guardedContent(guarded: AgentMessage[] | undefined, index: number) {
	const message = guarded?.[index] as { content?: { type: string; text?: string }[] } | undefined;
	if (!message?.content) throw new Error(`no guarded message at ${index}`);
	return message.content;
}

function pngBytes(width: number, height: number): Buffer {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(21);
	ihdr.writeUInt32BE(13, 0);
	ihdr.write("IHDR", 4);
	ihdr.writeUInt32BE(width, 8);
	ihdr.writeUInt32BE(height, 12);
	return Buffer.concat([sig, ihdr]);
}

function jpegBytes(width: number, height: number): Buffer {
	const soi = Buffer.from([0xff, 0xd8]);
	const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
	const sof = Buffer.alloc(9);
	sof[0] = 0xff;
	sof[1] = 0xc0;
	sof.writeUInt16BE(7, 2);
	sof[4] = 8;
	sof.writeUInt16BE(height, 5);
	sof.writeUInt16BE(width, 7);
	return Buffer.concat([soi, app0, sof]);
}

function gifBytes(width: number, height: number): Buffer {
	const b = Buffer.alloc(10);
	b.write("GIF89a", 0, "ascii");
	b.writeUInt16LE(width, 6);
	b.writeUInt16LE(height, 8);
	return b;
}

function webpRiff(chunk: string): Buffer {
	const b = Buffer.alloc(30);
	b.write("RIFF", 0, "ascii");
	b.writeUInt32LE(22, 4);
	b.write("WEBP", 8, "ascii");
	b.write(chunk, 12, "ascii");
	b.writeUInt32LE(10, 16);
	return b;
}

function webpVp8Bytes(width: number, height: number): Buffer {
	const b = webpRiff("VP8 ");
	b[23] = 0x9d;
	b[24] = 0x01;
	b[25] = 0x2a;
	b.writeUInt16LE(width, 26);
	b.writeUInt16LE(height, 28);
	return b;
}

function webpVp8lBytes(width: number, height: number): Buffer {
	const b = webpRiff("VP8L");
	b[20] = 0x2f;
	b.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
	return b;
}

function webpBytes(width: number, height: number): Buffer {
	const b = Buffer.alloc(30);
	b.write("RIFF", 0, "ascii");
	b.writeUInt32LE(22, 4);
	b.write("WEBP", 8, "ascii");
	b.write("VP8X", 12, "ascii");
	b.writeUInt32LE(10, 16);
	b.writeUIntLE(width - 1, 24, 3);
	b.writeUIntLE(height - 1, 27, 3);
	return b;
}

const image = (bytes: Buffer, mimeType = "image/png"): ImageContent => ({
	type: "image",
	data: bytes.toString("base64"),
	mimeType,
});

const user = (content: string | (ImageContent | { type: "text"; text: string })[]): AgentMessage =>
	({ role: "user", content, timestamp: 1 }) as AgentMessage;

const toolResult = (content: (ImageContent | { type: "text"; text: string })[]) =>
	({
		role: "toolResult",
		toolCallId: "tc1",
		toolName: "read",
		content,
		isError: false,
		timestamp: 1,
	}) as AgentMessage;

describe("imageDimensions", () => {
	test("reads PNG IHDR dimensions", () => {
		expect(imageDimensions(pngBytes(3024, 1964).toString("base64"))).toEqual({
			width: 3024,
			height: 1964,
		});
	});

	test("walks JPEG segments to the SOF frame header", () => {
		expect(imageDimensions(jpegBytes(4032, 3024).toString("base64"))).toEqual({
			width: 4032,
			height: 3024,
		});
	});

	test("reads GIF logical screen dimensions", () => {
		expect(imageDimensions(gifBytes(2500, 900).toString("base64"))).toEqual({
			width: 2500,
			height: 900,
		});
	});

	test("reads WebP VP8X canvas dimensions", () => {
		expect(imageDimensions(webpBytes(2600, 2200).toString("base64"))).toEqual({
			width: 2600,
			height: 2200,
		});
	});

	test("reads lossy WebP (VP8) frame dimensions", () => {
		expect(imageDimensions(webpVp8Bytes(3200, 1400).toString("base64"))).toEqual({
			width: 3200,
			height: 1400,
		});
		const noSync = webpVp8Bytes(3200, 1400);
		noSync[23] = 0x00;
		expect(imageDimensions(noSync.toString("base64"))).toBeUndefined();
	});

	test("reads lossless WebP (VP8L) packed dimensions", () => {
		expect(imageDimensions(webpVp8lBytes(9000, 123).toString("base64"))).toEqual({
			width: 9000,
			height: 123,
		});
		expect(imageDimensions(webpVp8lBytes(16384, 1).toString("base64"))).toEqual({
			width: 16384,
			height: 1,
		});
		const badSig = webpVp8lBytes(9000, 123);
		badSig[20] = 0x30;
		expect(imageDimensions(badSig.toString("base64"))).toBeUndefined();
	});

	test("sniffs from a bounded prefix — a multi-MB payload after the header is never a problem", () => {
		const big = Buffer.concat([pngBytes(3024, 1964), Buffer.alloc(4 * 1024 * 1024, 0xab)]);
		expect(imageDimensions(big.toString("base64"))).toEqual({ width: 3024, height: 1964 });
	});

	test("a JPEG whose SOF lies beyond the sniff bound reads as undefined — never stripped blind", () => {
		const filler = Buffer.alloc(0xffff + 2);
		filler[0] = 0xff;
		filler[1] = 0xe1;
		filler.writeUInt16BE(0xffff, 2);
		const sof = Buffer.alloc(9);
		sof[0] = 0xff;
		sof[1] = 0xc0;
		sof.writeUInt16BE(7, 2);
		sof.writeUInt16BE(100, 5);
		sof.writeUInt16BE(200, 7);
		const jpeg = Buffer.concat([
			Buffer.from([0xff, 0xd8]),
			...Array.from({ length: 5 }, () => filler),
			sof,
		]);
		expect(imageDimensions(jpeg.toString("base64"))).toBeUndefined();
	});

	test("returns undefined for unrecognized bytes and invalid base64", () => {
		expect(imageDimensions(Buffer.from("not an image at all").toString("base64"))).toBeUndefined();
		expect(imageDimensions("!!!not-base64!!!")).toBeUndefined();
		expect(imageDimensions("")).toBeUndefined();
	});
});

describe("guardOversizedImages", () => {
	test("keeps a 2000–8000px image while the context holds few images", () => {
		const messages = [user([{ type: "text", text: "look" }, image(pngBytes(3000, 2000))])];
		expect(guardOversizedImages(messages)).toBeUndefined();
	});

	test("always strips an image over the 8000px hard cap", () => {
		const messages = [user([image(pngBytes(9000, 100))])];
		const guarded = guardOversizedImages(messages);
		expect(guarded).toBeDefined();
		const content = guardedContent(guarded, 0);
		expect(content).toHaveLength(1);
		expect(content[0]?.type).toBe("text");
		expect(content[0]?.text).toContain("9000×100");
		expect(content[0]?.text).toContain(`${SINGLE_IMAGE_EDGE_LIMIT}px`);
	});

	test("applies the stricter 2000px cap once the context carries more than 20 images", () => {
		const small = image(pngBytes(100, 100));
		const big = image(pngBytes(2100, 1000));
		const messages: AgentMessage[] = [
			toolResult(Array.from({ length: MANY_IMAGE_THRESHOLD }, () => small)),
			user([big]),
		];
		const guarded = guardOversizedImages(messages);
		expect(guarded).toBeDefined();
		const tr = guardedContent(guarded, 0);
		expect(tr.every((b) => b.type === "image")).toBe(true);
		const u = guardedContent(guarded, 1);
		expect(u[0]?.type).toBe("text");
		expect(u[0]?.text).toContain(`${MANY_IMAGE_EDGE_LIMIT}px`);
	});

	test("the same 2100px image is kept while the context holds 20 images or fewer", () => {
		const small = image(pngBytes(100, 100));
		const messages: AgentMessage[] = [
			toolResult(Array.from({ length: MANY_IMAGE_THRESHOLD - 1 }, () => small)),
			user([image(pngBytes(2100, 1000))]),
		];
		expect(guardOversizedImages(messages)).toBeUndefined();
	});

	test("strips oversized images inside tool results too", () => {
		const messages = [
			toolResult([{ type: "text", text: "read it" }, image(jpegBytes(9500, 200), "image/jpeg")]),
		];
		const guarded = guardOversizedImages(messages);
		const content = guardedContent(guarded, 0);
		expect(content[0]).toEqual({ type: "text", text: "read it" });
		expect(content[1]?.type).toBe("text");
		expect(content[1]?.text).toContain("9500×200");
	});

	test("no-ops (returns undefined) when nothing is oversized", () => {
		const messages: AgentMessage[] = [
			user("plain string content"),
			user([{ type: "text", text: "hi" }, image(pngBytes(1568, 882))]),
			toolResult([{ type: "text", text: "ok" }]),
		];
		expect(guardOversizedImages(messages)).toBeUndefined();
	});

	test("leaves an image with unsniffable bytes untouched (never strips blind)", () => {
		const messages = [user([image(Buffer.from("mystery-format"))])];
		expect(guardOversizedImages(messages)).toBeUndefined();
	});

	test("strips an image over the 4.5MB encoded-base64 ceiling — dimensions within bounds, even unsniffable", () => {
		const hugeGif = Buffer.concat([gifBytes(1280, 960), Buffer.alloc(6 * 1024 * 1024, 0xab)]);
		const hugeMystery = Buffer.concat([
			Buffer.from("mystery-format"),
			Buffer.alloc(6 * 1024 * 1024, 0xcd),
		]);
		const guarded = guardOversizedImages([user([image(hugeGif, "image/gif"), image(hugeMystery)])]);
		expect(guarded).toBeDefined();
		const content = guardedContent(guarded, 0);
		expect(content.every((b) => b.type === "text")).toBe(true);
		expect(content[0]?.text).toContain("4.5MB image payload limit");
		expect(content[1]?.text).toContain("4.5MB image payload limit");
	});

	test("strips an image whose DECODED size is under Anthropic's 5MB but whose base64 exceeds pi's 4.5MB cap", () => {
		const decoded = Buffer.concat([
			gifBytes(100, 100),
			Buffer.alloc(Math.round(3.6 * 1024 * 1024) - gifBytes(100, 100).length, 0xab),
		]);
		expect(decoded.length).toBeLessThan(5 * 1024 * 1024);
		expect(decoded.toString("base64").length).toBeGreaterThan(4.5 * 1024 * 1024);
		const guarded = guardOversizedImages([user([image(decoded, "image/gif")])]);
		const content = guardedContent(guarded, 0);
		expect(content[0]?.text).toContain("4.5MB image payload limit");
	});

	test("strips a provider-unsupported media type even when small and within bounds — legacy HEIC/BMP heals", () => {
		const guarded = guardOversizedImages([
			user([
				image(Buffer.from("tiny-heic-payload"), "image/heic"),
				image(gifBytes(100, 100), "image/gif"),
			]),
		]);
		expect(guarded).toBeDefined();
		const content = guardedContent(guarded, 0);
		expect(content[0]?.type).toBe("text");
		expect(content[0]?.text).toContain("media type image/heic is not supported");
		expect(content[1]?.type).toBe("image");
	});

	test("the context image budget sits under Anthropic's 32MB request cap and never under one message's", () => {
		expect(CONTEXT_IMAGE_BASE64_BUDGET).toBe(24 * 1024 * 1024);
		expect(CONTEXT_IMAGE_BASE64_BUDGET).toBeLessThan(32 * 1024 * 1024);
		expect(CONTEXT_IMAGE_BASE64_BUDGET).toBeGreaterThanOrEqual(REQUEST_IMAGE_BASE64_BUDGET);
	});

	test("strips largest-first down to the request-wide 24MB image budget — each image alone is legal", () => {
		const mib = 1024 * 1024;
		const gif = (decodedBytes: number) =>
			image(
				Buffer.concat([
					gifBytes(100, 100),
					Buffer.alloc(decodedBytes - gifBytes(100, 100).length, 0xab),
				]),
				"image/gif",
			);
		const blocks = [3.1, 3.1, 3.1, 3.1, 3.1, 3.2, 3.3].map((m) => gif(Math.round(m * mib)));
		const guarded = guardOversizedImages([user(blocks)]);
		expect(guarded).toBeDefined();
		const content = guardedContent(guarded, 0);
		const stripped = content.filter((b) => b.type === "text");
		const kept = content.filter((b) => b.type === "image");
		expect(stripped.length).toBe(2);
		expect(kept.length).toBe(5);
		for (const note of stripped) expect(note.text).toContain("over the 24MB budget");
		const keptSizes = kept.map((b) => (b as { data?: string }).data?.length ?? 0);
		for (const size of keptSizes)
			expect(size).toBeLessThanOrEqual(Math.ceil((3.1 * mib) / 3) * 4 + 8);
	});

	test("keeps a request whose aggregate image payload is under the budget", () => {
		const mib = 1024 * 1024;
		const small = image(
			Buffer.concat([gifBytes(100, 100), Buffer.alloc(3 * mib, 0xab)]),
			"image/gif",
		);
		expect(guardOversizedImages([user([small, small, small])])).toBeUndefined();
	});

	test("keeps an image exactly at the encoded-base64 ceiling boundary", () => {
		const atLimit = Buffer.concat([
			gifBytes(100, 100),
			Buffer.alloc(3.375 * 1024 * 1024 - gifBytes(100, 100).length, 0xab),
		]);
		expect(atLimit.toString("base64").length).toBe(4.5 * 1024 * 1024);
		expect(guardOversizedImages([user([image(atLimit, "image/gif")])])).toBeUndefined();
	});

	test("re-evaluates the count-aware cap as it strips: largest-first, only down to the threshold", () => {
		const small = image(pngBytes(500, 500));
		const messages: AgentMessage[] = [
			toolResult(Array.from({ length: 18 }, () => small)),
			user([image(pngBytes(2600, 100)), image(pngBytes(2500, 100)), image(pngBytes(2400, 100))]),
		];
		const guarded = guardOversizedImages(messages);
		expect(guarded).toBeDefined();
		const tr = guardedContent(guarded, 0);
		expect(tr.every((b) => b.type === "image")).toBe(true);
		const u = guardedContent(guarded, 1);
		expect(u[0]?.type).toBe("text");
		expect(u[0]?.text).toContain("2600×100");
		expect(u[1]?.type).toBe("image");
		expect(u[2]?.type).toBe("image");
	});

	test("does not mutate the input messages", () => {
		const original = user([image(pngBytes(9000, 9000))]);
		const snapshot = JSON.parse(JSON.stringify(original));
		guardOversizedImages([original]);
		expect(original).toEqual(snapshot);
	});
});

describe("isAnthropicFamilyModel", () => {
	test("matches native Anthropic and Claude-through-a-front, and nothing else", () => {
		expect(isAnthropicFamilyModel({ provider: "anthropic", api: "anthropic-messages" })).toBe(true);
		expect(
			isAnthropicFamilyModel({ provider: "amazon-bedrock", id: "anthropic.claude-sonnet" }),
		).toBe(true);
		expect(
			isAnthropicFamilyModel({ provider: "openai", api: "openai-responses", id: "gpt-5" }),
		).toBe(false);
		expect(isAnthropicFamilyModel({ provider: "google", id: "gemini-3-pro" })).toBe(false);
		expect(isAnthropicFamilyModel(undefined)).toBe(false);
	});
});

type ContextHandler = (
	event: { type: "context"; messages: AgentMessage[] },
	ctx: {
		model:
			| {
					api?: string;
					provider?: string;
					id?: string;
					inputLimits?: { images?: { maxPerRequest?: number } };
			  }
			| undefined;
	},
) => unknown;

function registeredHandler(): ContextHandler {
	let handler: ContextHandler | undefined;
	const pi = {
		on: (event: string, h: ContextHandler) => {
			if (event === "context") handler = h;
		},
	};
	oversizedImageGuard(pi as never);
	if (!handler) throw new Error("no context handler registered");
	return handler;
}

const anthropicCtx = { model: { provider: "anthropic", api: "anthropic-messages", id: "claude" } };

test("oversizedImageGuard registers a context handler that returns replaced messages", async () => {
	const handler = registeredHandler();

	const clean = await handler({ type: "context", messages: [user("hello")] }, anthropicCtx);
	expect(clean).toBeUndefined();

	const dirty = (await handler(
		{ type: "context", messages: [user([image(pngBytes(9000, 100))])] },
		anthropicCtx,
	)) as { messages: AgentMessage[] };
	expect(dirty?.messages).toBeDefined();
});

test("the guard is a no-op for a non-Anthropic model — the caps are Anthropic's, not the provider's", async () => {
	const handler = registeredHandler();
	const oversized = { type: "context" as const, messages: [user([image(pngBytes(9000, 100))])] };

	expect(
		await handler(oversized, {
			model: { provider: "openai", api: "openai-responses", id: "gpt-5" },
		}),
	).toBeUndefined();
	expect(await handler(oversized, { model: undefined })).toBeUndefined();
});

describe("outgoing image count", () => {
	test("trims the oldest images in steps below the 100-image fallback, preserving text and stored history on retries", async () => {
		const handler = registeredHandler();
		const messages = Array.from({ length: 182 }, (_, index) =>
			user([{ type: "text", text: `caption ${index}` }, image(pngBytes(index + 1, 1))]),
		);
		const original = structuredClone(messages);
		const event = { type: "context" as const, messages };
		const result = (await handler(event, anthropicCtx)) as { messages: AgentMessage[] };
		expect(result?.messages).toHaveLength(182);
		for (let index = 0; index < messages.length; index++) {
			const content = guardedContent(result.messages, index);
			expect(content[0]).toEqual({ type: "text", text: `caption ${index}` });
			if (index < 100) expect(content[1]?.text).toContain("at most 100 images");
			else expect(result.messages[index]).toBe(messages[index]);
		}
		expect(messages).toEqual(original);
		expect(await handler(event, anthropicCtx)).toEqual(result);
		expect(await handler({ ...event, messages: result.messages }, anthropicCtx)).toBeUndefined();
	});

	test("counts occurrences across user and tool messages, even when the same image object is reused", async () => {
		const shared = image(pngBytes(1, 1));
		const messages = [
			user([shared, { type: "text", text: "first caption" }, shared]),
			toolResult([shared, { type: "text", text: "tool caption" }, shared]),
			user("continue"),
		];
		const result = (await registeredHandler()(
			{ type: "context", messages },
			{ model: { ...anthropicCtx.model, inputLimits: { images: { maxPerRequest: 1 } } } },
		)) as { messages: AgentMessage[] };
		const first = guardedContent(result?.messages, 0);
		const second = guardedContent(result?.messages, 1);
		expect(first.map((block) => block.type)).toEqual(["text", "text", "text"]);
		expect(first[1]).toEqual({ type: "text", text: "first caption" });
		expect(second[0]?.text).toContain("at most 1 image per request");
		expect(second[1]).toEqual({ type: "text", text: "tool caption" });
		expect(second[2]).toBe(shared);
		expect(result.messages[1]).toMatchObject({
			toolCallId: "tc1",
			toolName: "read",
			isError: false,
		});
		expect(result.messages[2]).toBe(messages[2]);
		expect(guardedContent(messages, 0)[0]).toBe(shared);
		expect(guardedContent(messages, 1)[0]).toBe(shared);
	});

	test("honors an explicit 600-image capacity and leaves an exact-count request alone", async () => {
		const handler = registeredHandler();
		const messages = [user(Array.from({ length: 182 }, () => image(pngBytes(1, 1))))];
		for (const maxPerRequest of [182, 600]) {
			expect(
				await handler(
					{ type: "context", messages },
					{ model: { ...anthropicCtx.model, inputLimits: { images: { maxPerRequest } } } },
				),
			).toBeUndefined();
		}
	});

	test("obeys another provider's declared count without applying Anthropic dimension rules", async () => {
		const newest = image(pngBytes(9500, 1));
		const messages = [user([image(pngBytes(1, 1)), image(pngBytes(2, 1)), newest])];
		const result = (await registeredHandler()(
			{ type: "context", messages },
			{
				model: {
					provider: "other-provider",
					id: "vision-model",
					inputLimits: { images: { maxPerRequest: 2 } },
				},
			},
		)) as { messages: AgentMessage[] };
		const content = guardedContent(result?.messages, 0);
		expect(content[0]?.text).toContain("at most 2 images");
		expect(content[1]?.type).toBe("image");
		expect(content[2]).toBe(newest);
	});

	test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
		"invalid count metadata (%s) uses the Anthropic fallback but does not invent another provider's cap",
		async (maxPerRequest) => {
			const handler = registeredHandler();
			const event = {
				type: "context" as const,
				messages: [user(Array.from({ length: 101 }, () => image(pngBytes(1, 1))))],
			};
			const inputLimits = { images: { maxPerRequest } };
			const result = (await handler(event, {
				model: { ...anthropicCtx.model, inputLimits },
			})) as { messages: AgentMessage[] };
			const content = guardedContent(result?.messages, 0);
			expect(content[0]?.text).toContain(`at most ${ANTHROPIC_IMAGE_COUNT_FALLBACK} images`);
			expect(content.filter((block) => block.type === "image")).toHaveLength(81);
			expect(
				await handler(event, { model: { provider: "other-provider", inputLimits } }),
			).toBeUndefined();
		},
	);

	test("the trim point moves once per step, so the kept prefix stays stable as images arrive", async () => {
		const handler = registeredHandler();
		const omitted = async (count: number) => {
			const messages = Array.from({ length: count }, (_, index) =>
				user([image(pngBytes(index + 1, 1))]),
			);
			const result = (await handler({ type: "context", messages }, anthropicCtx)) as {
				messages: AgentMessage[];
			};
			return result.messages.findIndex(
				(_, index) => guardedContent(result.messages, index)[0]?.type === "image",
			);
		};
		expect(await omitted(101)).toBe(20);
		expect(await omitted(110)).toBe(20);
		expect(await omitted(120)).toBe(20);
		expect(await omitted(121)).toBe(40);
	});

	test("the count runs before the request-wide budget, so it never strips the newest images", async () => {
		const sized = (kib: number, index: number) =>
			image(Buffer.concat([pngBytes(index + 1, 1), Buffer.alloc(kib * 768)]));
		const messages = [
			...Array.from({ length: 60 }, (_, index) => user([sized(100, index)])),
			...Array.from({ length: 90 }, (_, index) => user([sized(250, 60 + index)])),
		];
		const total = messages.reduce(
			(sum, message) => sum + (guardedContent([message], 0)[0] as ImageContent).data.length,
			0,
		);
		expect(total).toBeGreaterThan(CONTEXT_IMAGE_BASE64_BUDGET);
		const result = (await registeredHandler()({ type: "context", messages }, anthropicCtx)) as {
			messages: AgentMessage[];
		};
		for (let index = 0; index < messages.length; index++) {
			if (index < 60)
				expect(guardedContent(result.messages, index)[0]?.text).toContain("at most 100");
			else expect(result.messages[index]).toBe(messages[index]);
		}
	});

	test("already rejected oversized images do not consume the recent-image allowance", async () => {
		const keep = image(pngBytes(1, 1));
		const result = (await registeredHandler()(
			{ type: "context", messages: [user([keep, image(pngBytes(9000, 1))])] },
			{ model: { ...anthropicCtx.model, inputLimits: { images: { maxPerRequest: 1 } } } },
		)) as { messages: AgentMessage[] };
		const content = guardedContent(result?.messages, 0);
		expect(content[0]).toBe(keep);
		expect(content[1]?.text).toContain("8000px");
	});
});
