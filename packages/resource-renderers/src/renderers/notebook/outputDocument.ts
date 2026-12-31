import type { NotebookImageMime } from "./notebookModel";

export const NOTEBOOK_IMAGE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

export function notebookImageDataUrl(mime: NotebookImageMime, data: string): string {
	if (mime === "image/svg+xml") {
		return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}`;
	}
	return `data:${mime};base64,${data.replaceAll(/\s/g, "")}`;
}

export function buildNotebookSvgDocument(svg: string): string {
	const source = notebookImageDataUrl("image/svg+xml", svg);
	return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${NOTEBOOK_IMAGE_CSP}"></head><body><img src="${source}" alt=""></body></html>`;
}
