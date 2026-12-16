import { type PasteRequest, pasteMarkdown } from "./composerPasteMarkdown";

self.onmessage = (event: MessageEvent<PasteRequest>) => {
	self.postMessage(pasteMarkdown(event.data));
};
