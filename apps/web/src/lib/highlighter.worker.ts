import {
	type ChatHighlight,
	type CodeTokenRange,
	codeTokens,
	createChatStreams,
} from "./chatHighlighter";

export type HighlightRequest =
	| { kind: "highlight"; id: number; key: string; code: string; lang: string }
	| { kind: "tokens"; id: number; code: string; lang: string }
	| { kind: "release"; key: string };

export type HighlightReply =
	| { id: number; result: ChatHighlight }
	| { id: number; tokens: readonly CodeTokenRange[] | null };

const streams = createChatStreams();

self.onmessage = (event: MessageEvent<HighlightRequest>) => {
	const request = event.data;
	if (request.kind === "release") {
		streams.release(request.key);
		return;
	}
	if (request.kind === "tokens") {
		const { id, code, lang } = request;
		self.postMessage({ id, tokens: codeTokens(code, lang) } satisfies HighlightReply);
		return;
	}
	const { id, key, code, lang } = request;
	self.postMessage({ id, result: streams.highlight(key, code, lang) } satisfies HighlightReply);
};
