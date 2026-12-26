import type { AttachedImage } from "../chat/imageAttachment";
import type { ChatAttachment } from "../chat/types";
import { randomId, randomUuid } from "../lib";

export interface PromptImage extends AttachedImage {
	id: string;
	name: string;
	/** When the message it came back with was sent. */
	sentAt?: number | undefined;
}

export type PromptFileSource = { kind: "blob"; blob: Blob } | { kind: "local"; path: string };

export interface PromptFile {
	id: string;
	name: string;
	size: number;
	source: PromptFileSource;
	copied?: string;
}

export interface PromptImageError {
	id: string;
	name: string;
	reason: string;
}

export interface PromptImagesState {
	images: PromptImage[];
	files: PromptFile[];
	pending: number;
	errors: PromptImageError[];
	upload: AbortController | null;
	generation: string;
}

export function newPromptImagesState(): PromptImagesState {
	return {
		images: [],
		files: [],
		pending: 0,
		errors: [],
		upload: null,
		generation: randomId("prompt-images"),
	};
}

export function withRestoredImages(
	state: PromptImagesState,
	attachments: readonly ChatAttachment[],
	sentAt?: number,
): PromptImagesState {
	if (attachments.length === 0) return state;
	const restored = attachments.map((attachment) => ({ id: randomUuid(), ...attachment, sentAt }));
	const older = (image: PromptImage) =>
		sentAt !== undefined && image.sentAt !== undefined && image.sentAt <= sentAt;
	const at = state.images.findLastIndex(older) + 1;
	return { ...state, images: state.images.toSpliced(at, 0, ...restored) };
}

export function withoutPromptChips(
	state: PromptImagesState,
	ids: readonly string[],
): PromptImagesState {
	const gone = new Set(ids);
	return {
		...state,
		images: state.images.filter((image) => !gone.has(image.id)),
		files: state.files.filter((file) => !gone.has(file.id)),
		errors: state.errors.filter((error) => !gone.has(error.id)),
	};
}

export function withPendingWork(
	state: PromptImagesState,
	generation: string,
	delta: number,
): PromptImagesState {
	if (state.generation !== generation) return state;
	return { ...state, pending: state.pending + delta };
}

export function withCopiedPromptFile(
	state: PromptImagesState,
	id: string,
	path: string,
): PromptImagesState {
	if (!state.files.some((file) => file.id === id)) return state;
	return {
		...state,
		files: state.files.map((file) => (file.id === id ? { ...file, copied: path } : file)),
	};
}
