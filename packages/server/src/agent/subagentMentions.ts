import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	type AgentMessage,
	isMentionRecordFor,
	isSubagentMentionMessage,
	type MentionAgent,
	SUBAGENT_MENTION_CUSTOM_TYPE,
	type SubagentMention,
	type SubagentMentionDetails,
	type SubagentSystem,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";

const log = logger("subagent-mentions");

export const THINKRAIL_AGENT_TOOL = "Agent";
export const PI_SUBAGENT_TOOL = "subagent";
export const SUBAGENT_MENTION_INSTRUCTION_CUSTOM_TYPE = "subagent-mention-instruction";

const SUMMARY_MAX = 160;
const PI_SUBAGENTS_PACKAGE = "pi-subagents";
const PI_DISCOVERY_FILE = join("src", "agents", "agents.js");

export interface AgentCandidate {
	name: string;
	description: string;
	filePath?: string;
}

export function agentSummary(description: string): string {
	const flat = description
		.split(/\\n|\n|\s+Examples?:/)[0]
		?.replace(/\s+/g, " ")
		.trim()
		.replace(/^use (?:this|the) agent (?:when|for|to)\s+/i, "");
	if (!flat) return "";
	const sentence = flat.match(/^(.+?[.!?])(?=\s+[A-Z]|$)/)?.[1] ?? flat;
	const capped =
		sentence.length > SUMMARY_MAX ? `${sentence.slice(0, SUMMARY_MAX - 1)}…` : sentence;
	return capped.charAt(0).toUpperCase() + capped.slice(1);
}

function realPath(path: string | undefined): string | undefined {
	if (path === undefined) return undefined;
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

export function mergeMentionAgents(
	builtin: readonly AgentCandidate[],
	pi: readonly AgentCandidate[],
): MentionAgent[] {
	const piFiles = new Set(pi.flatMap((agent) => realPath(agent.filePath) ?? []));
	const entries: (AgentCandidate & { system: SubagentSystem })[] = [
		...pi.map((agent) => ({ ...agent, system: "pi" as const })),
		...builtin
			.filter((agent) => {
				const file = realPath(agent.filePath);
				return file === undefined || !piFiles.has(file);
			})
			.map((agent) => ({ ...agent, system: "thinkrail" as const })),
	];
	const systemsByName = new Map<string, Set<SubagentSystem>>();
	for (const { name, system } of entries) {
		const systems = systemsByName.get(name) ?? new Set();
		systems.add(system);
		systemsByName.set(name, systems);
	}
	return entries
		.map(({ name, description, system }) => ({
			name,
			system,
			token: (systemsByName.get(name)?.size ?? 0) > 1 ? `${system}/${name}` : name,
			summary: agentSummary(description),
			description,
		}))
		.sort((a, b) => a.token.localeCompare(b.token));
}

export function piSubagentsRoot(toolPath: string): string | undefined {
	let dir = dirname(toolPath);
	for (let depth = 0; depth < 8; depth++) {
		const manifest = join(dir, "package.json");
		if (existsSync(manifest)) {
			try {
				const name = (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name;
				if (name === PI_SUBAGENTS_PACKAGE && existsSync(join(dir, PI_DISCOVERY_FILE))) return dir;
			} catch {
				return undefined;
			}
		}
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
	return undefined;
}

interface PiDiscoveryModule {
	discoverAgents: (
		cwd: string,
		scope: "both",
		preferredModelProvider: undefined,
		options: { projectTrusted: boolean },
	) => { agents: { name: unknown; description: unknown; filePath: unknown }[] };
	clearAgentDiscoveryCache?: () => void;
}

const discoveryModules = new Map<string, Promise<PiDiscoveryModule>>();

function loadPiDiscovery(root: string): Promise<PiDiscoveryModule> {
	let loaded = discoveryModules.get(root);
	if (!loaded) {
		loaded = import(pathToFileURL(join(root, PI_DISCOVERY_FILE)).href).then((module) => {
			if (typeof module.discoverAgents !== "function") {
				throw new CodedError("PI_SUBAGENTS_DISCOVERY_FAILED", "discoverAgents is not exported");
			}
			return module as PiDiscoveryModule;
		});
		loaded.catch(() => discoveryModules.delete(root));
		discoveryModules.set(root, loaded);
	}
	return loaded;
}

/** Agents the npm `pi-subagents` would run; empty (and logged) when its internal discovery cannot be loaded. */
export async function listPiAgents(
	root: string,
	cwd: string,
	projectTrusted: boolean,
): Promise<AgentCandidate[]> {
	try {
		const discovery = await loadPiDiscovery(root);
		discovery.clearAgentDiscoveryCache?.();
		return discovery
			.discoverAgents(cwd, "both", undefined, { projectTrusted })
			.agents.flatMap((agent) =>
				typeof agent.name === "string" && agent.name.length > 0
					? [
							{
								name: agent.name,
								description: typeof agent.description === "string" ? agent.description : "",
								...(typeof agent.filePath === "string" ? { filePath: agent.filePath } : {}),
							},
						]
					: [],
			);
	} catch (error) {
		log.warn(
			"pi-subagents agent discovery failed",
			error instanceof CodedError
				? error
				: new CodedError("PI_SUBAGENTS_DISCOVERY_FAILED", "pi-subagents discovery threw"),
		);
		return [];
	}
}

/** Keeps only the mentions this session's catalog still offers, deduplicated, with their tokens. */
export function validateMentions(
	mentions: readonly SubagentMention[] | undefined,
	catalog: readonly MentionAgent[],
): SubagentMentionDetails["mentions"] {
	const valid: SubagentMentionDetails["mentions"] = [];
	for (const mention of mentions ?? []) {
		const agent = catalog.find(
			(entry) => entry.name === mention.name && entry.system === mention.system,
		);
		if (agent && !valid.some((kept) => kept.token === agent.token)) {
			valid.push({ name: agent.name, system: agent.system, token: agent.token });
		}
	}
	return valid;
}

export function mentionRecord(details: SubagentMentionDetails) {
	return {
		customType: SUBAGENT_MENTION_CUSTOM_TYPE,
		content: "",
		display: false,
		details,
	};
}

export function mentionInstruction(mentions: SubagentMentionDetails["mentions"]): string {
	const tags = mentions.map((mention) => `@${mention.token}`).join(", ");
	const howTo = mentions.map((mention) =>
		mention.system === "pi"
			? `- @${mention.token}: the \`${PI_SUBAGENT_TOOL}\` tool with agent "${mention.name}"`
			: `- @${mention.token}: the \`${THINKRAIL_AGENT_TOOL}\` tool with subagent_type "${mention.name}"`,
	);
	const parallel =
		mentions.length > 1
			? "Run them in parallel (one parallel `subagent` workflow and/or several `Agent` calls in the same response), each with the part of the request meant for it."
			: "Give it a complete, self-contained task.";
	return [
		`The user tagged ${tags} in the message above. You must delegate that message's work to the tagged agent${mentions.length > 1 ? "s" : ""} instead of doing it yourself:`,
		...howTo,
		parallel,
		"Then report their results to the user.",
	].join("\n");
}

/** A sent message's validated tags, kept until its `subagent-mention` record lands in the transcript. */
export interface PendingMention {
	details: SubagentMentionDetails;
	recorded: boolean;
}

/** Marks the first unrecorded tags `text` carries as recorded and returns them, so each message gets one record. */
export function claimPendingMention(
	pending: readonly PendingMention[],
	text: string,
): PendingMention | undefined {
	const entry = pending.find(
		(candidate) => !candidate.recorded && isMentionRecordFor(text, candidate.details),
	);
	if (entry) entry.recorded = true;
	return entry;
}

export function userText(message: AgentMessage): string | undefined {
	if (message.role !== "user") return undefined;
	if (typeof message.content === "string") return message.content;
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/**
 * Host extension: records a prompt's tags as its run starts, hides the `subagent-mention` records from
 * the model and places the must-delegate instruction right after each tagged user message, whatever
 * queue delivered it. Steered and queued messages are recorded by the host as they land.
 */
export function subagentMentionsExtension(
	pending: () => PendingMention[],
): (pi: ExtensionAPI) => void {
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			if (event.messageType !== "user") return;
			const claimed = claimPendingMention(pending(), event.prompt);
			return claimed ? { message: mentionRecord(claimed.details) } : undefined;
		});
		pi.on("context_with_system", (event) => {
			const records = [
				...pending().map((entry) => entry.details),
				...event.messages.flatMap((message) =>
					isSubagentMentionMessage(message) ? [message.details] : [],
				),
			];
			if (records.length === 0) return;
			const messages: AgentMessage[] = [];
			for (const message of event.messages) {
				if (isSubagentMentionMessage(message)) continue;
				messages.push(message);
				const text = userText(message);
				if (text === undefined) continue;
				const record = records.find((candidate) => isMentionRecordFor(text, candidate));
				if (!record || record.mentions.length === 0) continue;
				messages.push({
					role: "custom",
					customType: SUBAGENT_MENTION_INSTRUCTION_CUSTOM_TYPE,
					content: mentionInstruction(record.mentions),
					display: false,
					timestamp: message.timestamp,
				});
			}
			return { messages };
		});
	};
}
