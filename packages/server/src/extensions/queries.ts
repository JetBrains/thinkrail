import type { ExtensionHostServices, ExtensionQuery } from "@thinkrail/extension-api/server";
import { CodedError } from "@thinkrail/shared/codedError";
import { dropAnswer, type ExtensionDisabled } from "./inline";
import { type ServerExtensionEntry, serverExtensions } from "./registry";

export type ExtensionHostServicesFor = (
	extensionName: string,
	signal: AbortSignal,
	history: boolean,
) => ExtensionHostServices;

export interface ExtensionQueries {
	/** The `extension.query` dispatcher. */
	query(request: unknown): Promise<unknown>;
	/** Aborts and forgets the tables of disabled, replaced or removed extensions; a later query rebuilds one. */
	releaseDisabled(): void;
}

type QueryTable = Readonly<Record<string, ExtensionQuery>>;

interface BuiltTable {
	table: QueryTable;
	controller: AbortController;
}

function unknownQuery(message: string): CodedError {
	return new CodedError("UNKNOWN_EXTENSION_QUERY", message);
}

function disabledError(name: string): CodedError {
	return new CodedError("EXTENSION_DISABLED", `The ${name} extension is switched off`);
}

function parseRequest(request: unknown): { extension: string; method: string; params: unknown } {
	if (typeof request !== "object" || request === null) {
		throw unknownQuery("extension.query needs { extension, method }");
	}
	const { extension, method, params } = request as Record<string, unknown>;
	if (typeof extension !== "string" || typeof method !== "string") {
		throw unknownQuery("extension.query needs { extension, method }");
	}
	return { extension, method, params };
}

export function createExtensionQueries(options: {
	isDisabled: ExtensionDisabled;
	services: ExtensionHostServicesFor;
	entries?: readonly ServerExtensionEntry[];
}): ExtensionQueries {
	const tables = new Map<ServerExtensionEntry, BuiltTable>();

	const tableOf = (entry: ServerExtensionEntry): BuiltTable | undefined => {
		const { extension } = entry;
		if (!extension.queries) return undefined;
		let built = tables.get(entry);
		if (!built) {
			const controller = new AbortController();
			try {
				const services = options.services(
					extension.name,
					controller.signal,
					extension.history === true,
				);
				const table = extension.queries(services);
				if (
					!table ||
					typeof table !== "object" ||
					Array.isArray(table) ||
					table instanceof Promise ||
					Object.values(table).some((query) => typeof query !== "function")
				) {
					dropAnswer(table);
					throw unknownQuery(`${extension.name} returned an invalid query table`);
				}
				built = { table, controller };
			} catch (error) {
				controller.abort(error);
				throw error;
			}
			tables.set(entry, built);
		}
		return built;
	};

	return {
		async query(request) {
			const { extension: name, method, params } = parseRequest(request);
			const entry = (options.entries ?? serverExtensions()).find(
				(entry) => entry.extension.name === name,
			);
			if (!entry) throw unknownQuery(`No extension named ${name}`);
			if (options.isDisabled(name)) throw disabledError(name);
			const built = tableOf(entry);
			const table = built?.table;
			const query = table && Object.hasOwn(table, method) ? table[method] : undefined;
			if (!built || typeof query !== "function")
				throw unknownQuery(`${name} answers no query ${method}`);
			// Reject even when a stale third-party handler does not observe its signal.
			const { signal } = built.controller;
			const cancelled = Promise.withResolvers<never>();
			const abort = () => cancelled.reject(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
			try {
				return await Promise.race([cancelled.promise, query(params)]);
			} finally {
				signal.removeEventListener("abort", abort);
			}
		},
		releaseDisabled() {
			const active = new Set(options.entries ?? serverExtensions());
			for (const [entry, built] of tables) {
				if (active.has(entry) && !options.isDisabled(entry.extension.name)) continue;
				tables.delete(entry);
				built.controller.abort(disabledError(entry.extension.name));
			}
		},
	};
}
