import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { clampPageZoom } from "./pageZoom";

const PAGE_ZOOM_VERSION = 1;
const DEFAULT_PAGE_ZOOM = 1;
const MAX_PAGE_ZOOM_DOCUMENT_BYTES = 1024;

function readPageZoom(path: string): number {
	try {
		const stat = statSync(path, { throwIfNoEntry: false });
		if (!stat?.isFile() || stat.size > MAX_PAGE_ZOOM_DOCUMENT_BYTES) return DEFAULT_PAGE_ZOOM;
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof value !== "object" || value === null) return DEFAULT_PAGE_ZOOM;
		if (Reflect.get(value, "version") !== PAGE_ZOOM_VERSION) return DEFAULT_PAGE_ZOOM;
		const zoom: unknown = Reflect.get(value, "zoom");
		return typeof zoom === "number" && Number.isFinite(zoom)
			? clampPageZoom(zoom)
			: DEFAULT_PAGE_ZOOM;
	} catch {
		return DEFAULT_PAGE_ZOOM;
	}
}

export class PageZoomStore {
	readonly #path: string;
	readonly #reportError: (error: unknown) => void;
	#zoom: number;

	constructor(path: string, reportError: (error: unknown) => void) {
		this.#path = path;
		this.#reportError = reportError;
		this.#zoom = readPageZoom(path);
	}

	read(): number {
		return this.#zoom;
	}

	write(zoom: number): void {
		if (!Number.isFinite(zoom)) return;
		const next = clampPageZoom(zoom);
		if (next === this.#zoom) return;
		this.#zoom = next;
		const partial = `${this.#path}.partial`;
		try {
			mkdirSync(dirname(this.#path), { recursive: true });
			writeFileSync(partial, `${JSON.stringify({ version: PAGE_ZOOM_VERSION, zoom: next })}\n`);
			renameSync(partial, this.#path);
		} catch (error) {
			this.#reportError(error);
			try {
				rmSync(partial, { force: true });
			} catch {}
		}
	}
}
