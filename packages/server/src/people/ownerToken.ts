import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { readSecretFile, writeSecretFile } from "./secretFile";

const OWNER_TOKEN_FILE = "owner-token";
/** Overrides the stored token for one process (dev, e2e); a rotation replaces it. */
export const OWNER_TOKEN_ENV = "THINKRAIL_OWNER_TOKEN";
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,256}$/;

const newToken = (): string => randomBytes(32).toString("base64url");
const digest = (token: string): Buffer => createHash("sha256").update(token, "utf8").digest();

/** The credential the host's own launcher hands its own client: holding it makes a request the local owner. */
export class OwnerToken {
	readonly #path: string;
	#token: string;

	constructor(dir: string, env: NodeJS.ProcessEnv = process.env) {
		this.#path = join(dir, OWNER_TOKEN_FILE);
		const override = env[OWNER_TOKEN_ENV]?.trim();
		this.#token = override ? override : this.#stored();
	}

	#stored(): string {
		const stored = readSecretFile(this.#path)?.trim();
		if (stored && TOKEN_SHAPE.test(stored)) return stored;
		const token = newToken();
		writeSecretFile(this.#path, `${token}\n`);
		return token;
	}

	get value(): string {
		return this.#token;
	}

	/** Constant-time comparison; an absent candidate never matches. */
	matches(candidate: string | null | undefined): boolean {
		if (!candidate) return false;
		return timingSafeEqual(digest(candidate), digest(this.#token));
	}

	/** Replaces the token (persisted, and in place of an environment override) and returns the new one. */
	rotate(): string {
		const token = newToken();
		writeSecretFile(this.#path, `${token}\n`);
		this.#token = token;
		return token;
	}
}
