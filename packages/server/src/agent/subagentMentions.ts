import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	type AgentMessage,
	formatMentionToken,
	isSubagentMentionMessage,
	type MentionAgent,
	type RecordedSubagentMention,
	SUBAGENT_MENTION_CUSTOM_TYPE,
	type SubagentMention,
	type SubagentMentionDetails,
	type SubagentSystem,
	unquoteMentionToken,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";

const log = logger("subagent-mentions");

export const THINKRAIL_AGENT_TOOL = "Agent";
export const PI_SUBAGENT_TOOL = "subagent";
export const SUBAGENT_MENTION_INSTRUCTION_CUSTOM_TYPE = "subagent-mention-instruction";

const SUMMARY_MAX = 160;
const MAX_SPELLINGS = 4;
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
		.flatMap(({ name, description, system }) => {
			const token = formatMentionToken(
				(systemsByName.get(name)?.size ?? 0) > 1 ? `${system}/${name}` : name,
			);
			return token === undefined
				? []
				: [{ name, system, token, summary: agentSummary(description), description }];
		})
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

/** Whether `spelling` is a well-formed way to write `agent`: its token, or its bare name. */
function spells(agent: MentionAgent, spelling: string): boolean {
	const written = unquoteMentionToken(spelling);
	if (formatMentionToken(written) !== spelling) return false;
	return written === unquoteMentionToken(agent.token) || written === agent.name;
}

/** Keeps only the mentions this session's catalog still offers, once per agent, with the spellings the message used. */
export function validateMentions(
	mentions: readonly SubagentMention[] | undefined,
	catalog: readonly MentionAgent[],
): RecordedSubagentMention[] {
	const valid: RecordedSubagentMention[] = [];
	for (const mention of mentions ?? []) {
		const agent = catalog.find(
			(entry) => entry.name === mention.name && entry.system === mention.system,
		);
		if (!agent) continue;
		const spellings = (mention.spellings ?? []).filter(
			(spelling) => typeof spelling === "string" && spells(agent, spelling),
		);
		const kept = valid.find((entry) => entry.token === agent.token);
		const target = kept ?? {
			name: agent.name,
			system: agent.system,
			token: agent.token,
			spellings: [],
		};
		for (const spelling of spellings) {
			if (target.spellings.length < MAX_SPELLINGS && !target.spellings.includes(spelling))
				target.spellings.push(spelling);
		}
		if (!kept) valid.push(target);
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

export function userText(message: AgentMessage): string | undefined {
	if (message.role !== "user") return undefined;
	if (typeof message.content === "string") return message.content;
	return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

function hasImages(message: AgentMessage): boolean {
	return (
		message.role === "user" &&
		typeof message.content !== "string" &&
		message.content.some((part) => part.type === "image")
	);
}

/** One send's validated tags: `waiting` for its own message, `queued` in pi under a known text, then `claimed`. */
export interface TagBinding {
	mentions: RecordedSubagentMention[];
	state: "waiting" | "queued" | "claimed";
}

interface QueuedTags {
	binding: TagBinding;
	text: string;
}

/**
 * Keeps each send's tags with that send's own input (contracts SPEC § Subagent mentions): a binding is keyed by
 * the send's stage, follows it into pi's queue, and is claimed by the user message it becomes. Nothing outlives
 * its input: a drained queue releases its tags, and a binding nobody claims is garbage with its stage.
 */
export function createMentionTracker() {
	const bindings = new WeakMap<object, TagBinding>();
	const sending = new AsyncLocalStorage<TagBinding>();
	const queued = new Map<string, QueuedTags[]>();
	const claimed = new Map<string, SubagentMentionDetails[]>();

	return {
		/** Keys `binding` by the send's stage, the identity its input keeps while staged, queued or requeued. */
		bind(key: object, binding: TagBinding): void {
			bindings.set(key, binding);
		},
		/** Runs a send's submission so the user message it starts directly can find its tags. */
		submitWith<T>(binding: TagBinding, submit: () => Promise<T>): Promise<T> {
			return sending.run(binding, submit);
		},
		/** pi queued `text` for the send keyed by `key`; its tags wait for that queued message. */
		queue(sessionId: string, key: object | undefined, text: string): void {
			const binding = key ? bindings.get(key) : undefined;
			if (!binding || binding.state === "claimed") return;
			binding.state = "queued";
			const lane = queued.get(sessionId) ?? [];
			lane.push({ binding, text });
			queued.set(sessionId, lane);
		},
		/** The host emptied pi's queue: queued tags go back to waiting until (and unless) their input is queued again. */
		drainQueued(sessionId: string): void {
			for (const item of queued.get(sessionId) ?? []) {
				if (item.binding.state === "queued") item.binding.state = "waiting";
			}
			queued.delete(sessionId);
		},
		withdraw(sessionId: string, binding: TagBinding): void {
			const lane = queued.get(sessionId)?.filter((item) => item.binding !== binding);
			if (lane) queued.set(sessionId, lane);
			if (binding.state !== "claimed") binding.state = "waiting";
		},
		/** The tags `message` carries, bound to it by its timestamp; each send's tags are claimed once. */
		claim(sessionId: string, message: AgentMessage): SubagentMentionDetails | undefined {
			if (message.role !== "user") return undefined;
			let binding = sending.getStore();
			if (binding?.state !== "waiting") {
				binding = undefined;
				const text = userText(message) ?? "";
				const imageHint = hasImages(message);
				const lane = queued.get(sessionId) ?? [];
				const index = lane.findIndex(
					(item) =>
						item.binding.state === "queued" &&
						(item.text === text || (imageHint && text.startsWith(`${item.text}\n\n`))),
				);
				if (index >= 0) binding = lane.splice(index, 1)[0]?.binding;
			}
			if (!binding) return undefined;
			binding.state = "claimed";
			const details: SubagentMentionDetails = {
				messageTimestamp: message.timestamp,
				mentions: binding.mentions,
			};
			claimed.set(sessionId, [...(claimed.get(sessionId) ?? []), details]);
			return details;
		},
		/** Claimed tags whose record has not landed in the transcript yet. */
		claimedFor(sessionId: string): readonly SubagentMentionDetails[] {
			return claimed.get(sessionId) ?? [];
		},
		landed(sessionId: string, details: SubagentMentionDetails): void {
			const left = (claimed.get(sessionId) ?? []).filter((entry) => entry !== details);
			if (left.length > 0) claimed.set(sessionId, left);
			else claimed.delete(sessionId);
		},
		forget(sessionId: string): void {
			queued.delete(sessionId);
			claimed.delete(sessionId);
		},
	};
}

export type MentionTracker = ReturnType<typeof createMentionTracker>;

/**
 * Host extension: hides the `subagent-mention` records from the model and places the must-delegate
 * instruction right after the user message each record names by timestamp, whatever queue delivered it.
 */
export function subagentMentionsExtension(
	claimedFor: () => readonly SubagentMentionDetails[],
): (pi: ExtensionAPI) => void {
	return (pi) => {
		pi.on("context_with_system", (event) => {
			const records = [
				...claimedFor(),
				...event.messages.flatMap((message) =>
					isSubagentMentionMessage(message) ? [message.details] : [],
				),
			];
			if (records.length === 0) return;
			const used = new Set<SubagentMentionDetails>();
			const messages: AgentMessage[] = [];
			for (const message of event.messages) {
				if (isSubagentMentionMessage(message)) continue;
				messages.push(message);
				if (message.role !== "user") continue;
				const record = records.find(
					(candidate) => !used.has(candidate) && candidate.messageTimestamp === message.timestamp,
				);
				if (!record || record.mentions.length === 0) continue;
				used.add(record);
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
