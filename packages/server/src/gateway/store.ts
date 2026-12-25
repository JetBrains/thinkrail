import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type {
	GatewayProvider,
	GatewayProviderDraft,
	GatewayProviderKind,
	GatewayUsage,
} from "@thinkrail/contracts";
import { isGatewayProviderId, isGatewayProviderKind } from "@thinkrail/contracts";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import { encodeGatewayLink, type GatewayLink, newGatewaySecret, parseGatewayLink } from "../people";
import { osUserForPerson } from "../spawner";

const PROVIDERS_FILE = "providers.json";
const TOKENS_FILE = "model-tokens.json";
const USAGE_FILE = "usage.json";
const REMOVALS_FILE = "removals.json";
const LINKS_DIR = "links";
const TOKEN_PREFIX = "trg_";
const TOKEN_BYTES = 32;
const USAGE_FLUSH_MS = 2_000;
const MAX_PROVIDERS = 32;
const MAX_MODELS = 200;

interface StoredProvider extends GatewayProvider {
	readonly apiKey: string;
}

type StoredToken =
	| { readonly token: string; readonly issuedAt: number }
	| { readonly revokedAt: number };

export interface TokenUsage {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cacheReadTokens: number;
	readonly cacheWriteTokens: number;
}

/** A provider the model proxy forwards to, with the key only the gateway holds. */
export interface UpstreamProvider {
	readonly id: string;
	readonly kind: GatewayProviderKind;
	readonly baseUrl: string;
	readonly apiKey: string;
	/** The models the admin shared; empty shares every one. */
	readonly models: readonly string[];
}

/** An admin input the store refuses; the admin surface shows it as an invalid request. */
export class GatewayInputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GatewayInputError";
	}
}

const digest = (token: string): string => createHash("sha256").update(token).digest("base64url");

function readJson(path: string): unknown {
	try {
		return JSON.parse(readSecretFile(path) ?? "null");
	} catch {
		return null;
	}
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function isStoredProvider(value: unknown): value is StoredProvider {
	if (!isObject(value)) return false;
	return (
		isGatewayProviderId(value.id) &&
		typeof value.name === "string" &&
		isGatewayProviderKind(value.kind) &&
		typeof value.baseUrl === "string" &&
		typeof value.apiKey === "string" &&
		Array.isArray(value.models) &&
		value.models.every((model) => typeof model === "string") &&
		typeof value.createdAt === "number" &&
		typeof value.updatedAt === "number"
	);
}

function upstreamBase(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new GatewayInputError("The provider's base URL is not a URL.");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new GatewayInputError("The provider's base URL must be http or https.");
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new GatewayInputError("The provider's base URL cannot carry credentials or a query.");
	}
	return url.toString().replace(/\/+$/, "");
}

function providerIdFor(name: string, taken: ReadonlySet<string>): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "provider";
	for (let n = 1; ; n += 1) {
		const id = n === 1 ? base : `${base}-${n}`;
		if (!taken.has(id)) return id;
	}
}

/** The gateway's own files under its directory, all 0600: shared providers and their keys, model tokens, usage, links. */
export class GatewayStore {
	readonly #dir: string;
	readonly #now: () => number;
	#providers: StoredProvider[];
	#tokens: Readonly<Record<string, StoredToken>>;
	#byToken = new Map<string, string>();
	/** People whose removal has begun and is not finished. */
	readonly #removing: Set<string>;
	readonly #usage = new Map<string, GatewayUsage>();
	#usageTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(dir: string, now: () => number = Date.now) {
		this.#dir = dir;
		this.#now = now;
		const providers = readJson(join(dir, PROVIDERS_FILE));
		this.#providers =
			isObject(providers) && Array.isArray(providers.providers)
				? providers.providers.filter(isStoredProvider)
				: [];
		const tokens = readJson(join(dir, TOKENS_FILE));
		this.#tokens =
			isObject(tokens) && isObject(tokens.people) ? this.#validTokens(tokens.people) : {};
		this.#index();
		const removals = readJson(join(dir, REMOVALS_FILE));
		this.#removing = new Set(
			isObject(removals) && Array.isArray(removals.people) ? removals.people.map(String) : [],
		);
		const usage = readJson(join(dir, USAGE_FILE));
		if (isObject(usage) && Array.isArray(usage.usage)) {
			for (const row of usage.usage as GatewayUsage[]) {
				if (typeof row?.personId === "string" && typeof row.providerId === "string") {
					this.#usage.set(`${row.personId}\n${row.providerId}`, row);
				}
			}
		}
	}

	#validTokens(people: Record<string, unknown>): Record<string, StoredToken> {
		const valid: Record<string, StoredToken> = {};
		for (const [personId, entry] of Object.entries(people)) {
			if (!isObject(entry)) continue;
			if (typeof entry.token === "string" && typeof entry.issuedAt === "number") {
				valid[personId] = { token: entry.token, issuedAt: entry.issuedAt };
			} else if (typeof entry.revokedAt === "number") {
				valid[personId] = { revokedAt: entry.revokedAt };
			}
		}
		return valid;
	}

	#index(): void {
		this.#byToken = new Map(
			Object.entries(this.#tokens).flatMap(([personId, entry]) =>
				"token" in entry ? [[digest(entry.token), personId] as const] : [],
			),
		);
	}

	#write(name: string, value: unknown): void {
		writeSecretFile(join(this.#dir, name), `${JSON.stringify(value, null, "\t")}\n`);
	}

	providers(): GatewayProvider[] {
		return this.#providers.map(({ apiKey: _key, ...provider }) => provider);
	}

	upstream(providerId: string): UpstreamProvider | undefined {
		const provider = this.#providers.find((candidate) => candidate.id === providerId);
		return (
			provider && {
				id: provider.id,
				kind: provider.kind,
				baseUrl: provider.baseUrl,
				apiKey: provider.apiKey,
				models: provider.models,
			}
		);
	}

	/** The shared providers' ids, and those usage is still counted under. */
	#providerIdsEverUsed(): ReadonlySet<string> {
		return new Set([
			...this.#providers.map((provider) => provider.id),
			...this.usage().map((row) => row.providerId),
		]);
	}

	/** Adds or replaces a shared provider; a new one, or one moved to another origin, needs its key, any other edit without one keeps the stored key. */
	saveProvider(draft: GatewayProviderDraft): GatewayProvider {
		const name = typeof draft.name === "string" ? draft.name.trim().slice(0, 128) : "";
		if (!name) throw new GatewayInputError("The provider needs a name.");
		if (!isGatewayProviderKind(draft.kind)) throw new GatewayInputError("Unknown provider kind.");
		const baseUrl = upstreamBase(String(draft.baseUrl ?? ""));
		const models = Array.isArray(draft.models)
			? [...new Set(draft.models.map((model) => String(model).trim()).filter(Boolean))]
			: [];
		if (models.length > MAX_MODELS || models.some((model) => model.length > 256)) {
			throw new GatewayInputError("Too many or too long model ids.");
		}
		if (draft.kind === "openai-compatible" && models.length === 0) {
			throw new GatewayInputError("An OpenAI-compatible provider needs its model ids.");
		}
		const apiKey = typeof draft.apiKey === "string" ? draft.apiKey.trim() : "";
		const previous = draft.id ? this.#providers.find((p) => p.id === draft.id) : undefined;
		if (draft.id && !previous) throw new GatewayInputError("That provider is gone.");
		if (!previous && !apiKey) throw new GatewayInputError("A new provider needs its API key.");
		if (previous && !apiKey && new URL(previous.baseUrl).origin !== new URL(baseUrl).origin) {
			throw new GatewayInputError("A provider moved to another address needs its API key again.");
		}
		if (!previous && this.#providers.length >= MAX_PROVIDERS) {
			throw new GatewayInputError("Too many providers.");
		}
		const now = this.#now();
		const saved: StoredProvider = {
			id: previous?.id ?? providerIdFor(name, this.#providerIdsEverUsed()),
			name,
			kind: draft.kind,
			baseUrl,
			models,
			apiKey: apiKey || (previous?.apiKey ?? ""),
			createdAt: previous?.createdAt ?? now,
			updatedAt: now,
		};
		this.#saveProviders(
			previous
				? this.#providers.map((provider) => (provider.id === saved.id ? saved : provider))
				: [...this.#providers, saved],
		);
		const { apiKey: _key, ...shown } = saved;
		return shown;
	}

	removeProvider(providerId: string): void {
		const next = this.#providers.filter((provider) => provider.id !== providerId);
		if (next.length === this.#providers.length)
			throw new GatewayInputError("That provider is gone.");
		this.#saveProviders(next);
	}

	#saveProviders(next: StoredProvider[]): void {
		this.#write(PROVIDERS_FILE, { version: 1, providers: next });
		this.#providers = next;
	}

	#saveToken(personId: string, entry: StoredToken | null): void {
		const { [personId]: _previous, ...others } = this.#tokens;
		const next = entry ? { ...others, [personId]: entry } : others;
		this.#write(TOKENS_FILE, { version: 1, people: next });
		this.#tokens = next;
		this.#index();
	}

	/** The person's model-proxy token, issued on first need; null while the admin keeps it revoked. */
	tokenFor(personId: string): string | null {
		const entry = this.#tokens[personId];
		if (entry) return "token" in entry ? entry.token : null;
		const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
		this.#saveToken(personId, { token, issuedAt: this.#now() });
		return token;
	}

	/** Who a model-proxy token belongs to, or null for an unknown or revoked one. */
	personOfToken(token: string): string | null {
		return this.#byToken.get(digest(token)) ?? null;
	}

	/** Revoking drops the token at once; restoring issues a new one, so a leaked old token stays dead. */
	setModelAccess(personId: string, enabled: boolean): void {
		const entry = this.#tokens[personId];
		if (enabled) {
			if (entry && "revokedAt" in entry) this.#saveToken(personId, null);
			return;
		}
		this.#saveToken(personId, { revokedAt: this.#now() });
	}

	revokedPeople(): string[] {
		return Object.entries(this.#tokens)
			.filter(([, entry]) => "revokedAt" in entry)
			.map(([personId]) => personId);
	}

	#forgetToken(personId: string): void {
		if (this.#tokens[personId]) this.#saveToken(personId, null);
	}

	#saveRemovals(): void {
		this.#write(REMOVALS_FILE, { version: 1, people: [...this.#removing] });
	}

	/** Kept on disk, so a removal that failed or was cut short still counts after a gateway restart. */
	beginRemoval(personId: string): void {
		this.#removing.add(personId);
		this.#saveRemovals();
		this.#forgetToken(personId);
	}

	isBeingRemoved(personId: string): boolean {
		return this.#removing.has(personId);
	}

	/** Once the person has left the people store. */
	endRemoval(personId: string): void {
		this.#removing.delete(personId);
		this.#saveRemovals();
		this.#forgetToken(personId);
	}

	recordUsage(personId: string, providerId: string, usage: TokenUsage | null): void {
		const key = `${personId}\n${providerId}`;
		const row = this.#usage.get(key);
		this.#usage.set(key, {
			personId,
			providerId,
			requests: (row?.requests ?? 0) + 1,
			inputTokens: (row?.inputTokens ?? 0) + (usage?.inputTokens ?? 0),
			outputTokens: (row?.outputTokens ?? 0) + (usage?.outputTokens ?? 0),
			cacheReadTokens: (row?.cacheReadTokens ?? 0) + (usage?.cacheReadTokens ?? 0),
			cacheWriteTokens: (row?.cacheWriteTokens ?? 0) + (usage?.cacheWriteTokens ?? 0),
			lastUsedAt: this.#now(),
		});
		this.#usageTimer ??= setTimeout(() => this.flush(), USAGE_FLUSH_MS);
	}

	usage(): GatewayUsage[] {
		return [...this.#usage.values()];
	}

	/** Writes recorded usage now instead of after the short delay that batches it. */
	flush(): void {
		if (!this.#usageTimer) return;
		clearTimeout(this.#usageTimer);
		this.#usageTimer = null;
		this.#write(USAGE_FILE, { version: 1, usage: this.usage() });
	}

	/** The gateway's copy of a person's link (their id, name and signing key), created once and kept. */
	linkFor(personId: string, name: string): { readonly link: GatewayLink; readonly path: string } {
		const path = join(this.#dir, LINKS_DIR, `${osUserForPerson(personId)}.json`);
		const stored = parseGatewayLink(readSecretFile(path) ?? "");
		if (stored?.personId === personId) return { link: stored, path };
		const link: GatewayLink = { personId, name, secret: newGatewaySecret() };
		writeSecretFile(path, encodeGatewayLink(link));
		return { link, path };
	}
}
