import {
	DEFAULT_CONFIG,
	hasControlCharacter,
	isThinkingLevel,
	type SubagentDefaultFields,
	type SubagentDefaults,
	subagentRoleDefaults,
	type WireModel,
} from "@thinkrail/contracts";
import { isRecord } from "./attributionProtocol";

function isIdentifier(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.trim() === value &&
		!hasControlCharacter(value)
	);
}

function isModel(value: unknown): value is Pick<WireModel, "provider" | "id"> {
	return (
		isRecord(value) &&
		Object.keys(value).length === 2 &&
		isIdentifier(value.provider) &&
		isIdentifier(value.id)
	);
}

export function mergeSubagentDefaults(
	value: unknown,
	current?: SubagentDefaults,
): SubagentDefaults {
	const base = current ?? DEFAULT_CONFIG.subagentDefaults;
	const next = { ...base, roles: { ...base.roles } };
	function invalid() {
		if (current) throw new Error("Invalid subagentDefaults");
	}
	function fields<S extends "chat" | "global">(
		raw: unknown,
		source: S,
		prior?: SubagentDefaultFields<S>,
	): SubagentDefaultFields<S> {
		const result: SubagentDefaultFields<S> = { ...prior };
		if (!isRecord(raw)) {
			invalid();
			return result;
		}
		for (const [key, choice] of Object.entries(raw)) {
			if (key === "model" || key === "effort") {
				if (choice === null) delete result[key];
				else if (choice === "parent") result[key] = "parent";
				else if (choice === source) result[key] = source;
				else if (key === "model" && isModel(choice))
					result.model = { provider: choice.provider, id: choice.id };
				else if (key === "effort" && isThinkingLevel(choice)) result.effort = choice;
				else invalid();
			} else invalid();
		}
		return result;
	}
	if (!isRecord(value)) {
		invalid();
		return next;
	}
	for (const [key, raw] of Object.entries(value)) {
		if (key === "global") next.global = fields(raw, "chat", base.global);
		else if (key === "unavailable" && (raw === "fallback" || raw === "stop"))
			next.unavailable = raw;
		else if (key === "roles" && isRecord(raw)) {
			for (const [name, patch] of Object.entries(raw)) {
				if (!isIdentifier(name)) {
					invalid();
					continue;
				}
				const role = fields(patch, "global", subagentRoleDefaults(base.roles, name));
				if (Object.keys(role).length) {
					Object.defineProperty(next.roles, name, {
						value: role,
						enumerable: true,
						configurable: true,
						writable: true,
					});
				} else delete next.roles[name];
			}
		} else invalid();
	}
	return next;
}
