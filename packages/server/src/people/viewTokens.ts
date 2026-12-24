import { randomBytes } from "node:crypto";
import { posix } from "node:path";

export const VIEW_TOKEN_TTL_MS = 15 * 60_000;
export const MAX_VIEW_TOKENS = 1024;

/** Whose read access a view token lends: the owner token's holder, or one signed-in device. */
export type ViewHolder = (
	| { readonly owner: true }
	| { readonly personId: string; readonly deviceId: string }
) & {
	/** The cookie session that asked for it, which it ends with. */
	readonly signInId?: string;
};

interface ViewToken {
	readonly holder: ViewHolder;
	readonly workspaceId: string;
	/** The folder it reads, workspace-relative; `""` is the workspace root. */
	readonly folder: string;
	readonly expiresAt: number;
}

/** A workspace-relative path in normal form, or null when it is absolute or climbs out. */
function relativePath(path: string): string | null {
	if (path === "" || path.endsWith("/") || path.includes("\\") || path.includes("\0")) return null;
	const normal = posix.normalize(path);
	if (posix.isAbsolute(normal) || normal === ".." || normal.startsWith("../")) return null;
	return normal === "." ? "" : normal;
}

/** The folder a page lives in, which its view token reads: the page, its siblings and their subfolders. */
export function viewFolderOf(path: string): string | null {
	const page = relativePath(path);
	if (page === null || page === "") return null;
	const folder = posix.dirname(page);
	return folder === "." ? "" : folder;
}

/** Short-lived, in-memory capabilities for cookie-less `/view/~<token>/…` URLs, each bound to one folder. */
export class ViewTokens {
	readonly #now: () => number;
	readonly #byToken = new Map<string, ViewToken>();

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	mint(
		holder: ViewHolder,
		workspaceId: string,
		folder: string,
	): { token: string; expiresAt: number } {
		const now = this.#now();
		for (const [token, view] of this.#byToken) {
			if (view.expiresAt <= now) this.#byToken.delete(token);
		}
		while (this.#byToken.size >= MAX_VIEW_TOKENS) {
			const oldest = this.#byToken.keys().next().value;
			if (oldest === undefined) break;
			this.#byToken.delete(oldest);
		}
		const token = randomBytes(24).toString("base64url");
		const expiresAt = now + VIEW_TOKEN_TTL_MS;
		this.#byToken.set(token, { holder, workspaceId, folder, expiresAt });
		return { token, expiresAt };
	}

	/** The token's holder when it is live and its folder holds `path` in `workspaceId`; else undefined. */
	holderFor(token: string, workspaceId: string, path: string): ViewHolder | undefined {
		const view = this.#byToken.get(token);
		if (!view) return undefined;
		if (view.expiresAt <= this.#now()) {
			this.#byToken.delete(token);
			return undefined;
		}
		const requested = relativePath(path);
		if (view.workspaceId !== workspaceId || requested === null || requested === "")
			return undefined;
		const inside = view.folder === "" || requested.startsWith(`${view.folder}/`);
		return inside ? view.holder : undefined;
	}

	dropOwner(): void {
		this.#dropWhere((holder) => "owner" in holder);
	}

	dropDevice(deviceId: string): void {
		this.#dropWhere((holder) => "deviceId" in holder && holder.deviceId === deviceId);
	}

	dropPerson(personId: string): void {
		this.#dropWhere((holder) => "personId" in holder && holder.personId === personId);
	}

	dropSignIns(ids: readonly string[]): void {
		this.#dropWhere(({ signInId }) => signInId !== undefined && ids.includes(signInId));
	}

	#dropWhere(matches: (holder: ViewHolder) => boolean): void {
		for (const [token, view] of this.#byToken) {
			if (matches(view.holder)) this.#byToken.delete(token);
		}
	}
}
