import type { TokenUsage } from "./store";

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const count = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/** The token counts one provider event or body reports: Anthropic Messages, OpenAI Chat Completions or Responses. */
export function reportedUsage(event: unknown): Partial<TokenUsage> | null {
	if (!isObject(event)) return null;
	const message = isObject(event.message) ? event.message : undefined;
	const response = isObject(event.response) ? event.response : undefined;
	const usage = [event.usage, message?.usage, response?.usage].find(isObject);
	if (!usage) return null;
	const promptDetails = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
	const inputDetails = isObject(usage.input_tokens_details) ? usage.input_tokens_details : {};
	const reported: Partial<Record<keyof TokenUsage, number | undefined>> = {
		inputTokens: count(usage.input_tokens) ?? count(usage.prompt_tokens),
		outputTokens: count(usage.output_tokens) ?? count(usage.completion_tokens),
		cacheReadTokens:
			count(usage.cache_read_input_tokens) ??
			count(promptDetails.cached_tokens) ??
			count(inputDetails.cached_tokens),
		cacheWriteTokens: count(usage.cache_creation_input_tokens),
	};
	const defined = Object.entries(reported).filter(([, value]) => value !== undefined);
	return defined.length > 0 ? (Object.fromEntries(defined) as Partial<TokenUsage>) : null;
}

/** Reads usage out of a response body as it streams past: later events replace earlier counts. */
export class UsageMeter {
	readonly #stream: boolean;
	readonly #decoder = new TextDecoder();
	#pending = "";
	readonly #json: string[] = [];
	#jsonBytes = 0;
	#usage: Partial<TokenUsage> = {};
	#seen = false;

	constructor(contentType: string | null) {
		this.#stream = contentType?.includes("text/event-stream") ?? false;
	}

	#merge(event: unknown): void {
		const reported = reportedUsage(event);
		if (!reported) return;
		this.#usage = { ...this.#usage, ...reported };
		this.#seen = true;
	}

	#line(line: string): void {
		if (!line.startsWith("data:")) return;
		const data = line.slice(5).trim();
		if (data === "" || data === "[DONE]") return;
		try {
			this.#merge(JSON.parse(data));
		} catch {}
	}

	feed(chunk: Uint8Array): void {
		const text = this.#decoder.decode(chunk, { stream: true });
		if (!this.#stream) {
			this.#jsonBytes += chunk.byteLength;
			if (this.#jsonBytes <= MAX_JSON_BYTES) this.#json.push(text);
			return;
		}
		const lines = (this.#pending + text).split(/\r?\n/);
		this.#pending = lines.pop() ?? "";
		if (this.#pending.length > MAX_LINE_BYTES) this.#pending = "";
		for (const line of lines) this.#line(line);
	}

	/** The counts the body reported, zero where it named none; null when it reported no usage at all. */
	finish(): TokenUsage | null {
		const rest = this.#decoder.decode();
		if (this.#stream) {
			this.#line(this.#pending + rest);
		} else if (this.#jsonBytes <= MAX_JSON_BYTES) {
			try {
				this.#merge(JSON.parse(this.#json.join("") + rest));
			} catch {}
		}
		if (!this.#seen) return null;
		return {
			inputTokens: this.#usage.inputTokens ?? 0,
			outputTokens: this.#usage.outputTokens ?? 0,
			cacheReadTokens: this.#usage.cacheReadTokens ?? 0,
			cacheWriteTokens: this.#usage.cacheWriteTokens ?? 0,
		};
	}
}
