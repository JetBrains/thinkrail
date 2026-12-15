import type { Model } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionContext,
	ExtensionFactory,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	type ChildHandle,
	createDelegationService,
	DEFAULT_SCOPE,
	type DelegationRunDetails,
	type DelegationService,
	defaultDelegationRoot,
	deriveChildSessionFile,
	type RunOutcome,
	type RunStatus,
} from "pi-delegation";
import { Type } from "typebox";
import { type AgentDefinition, discoverAgentDefinitions } from "./definitions";
import { type AgentDefaults, RECURSION_GUARD_TOOLS, toSpawnMapping } from "./mapping";
import { THINKING_LEVELS } from "./thinking";

export const SUBAGENT_COMPLETION_MESSAGE = "subagent-completion";

export type CompletionDelivery = "wake" | "run" | "appended";

type AgentDetails = DelegationRunDetails & { modelWarning?: string };
export type SubagentCompletionDetails = AgentDetails & { delivery?: CompletionDelivery };

const MAX_RESULT_CHARS = 50_000;

export interface SubagentsExtensionOptions {
	service?: DelegationService;
	delegationRoot?: string;
	scope?: string;
	isEnabled?: () => boolean;
	isAgentEnabled?: (name: string) => boolean;
	canDeliverCompletion?: () => boolean;
	defaults?: (name: string) => AgentDefaults | undefined;
	availableModels?: (ctx: ExtensionContext) => readonly Pick<Model<string>, "provider" | "id">[];
}

export interface Subagents {
	extension: ExtensionFactory;
	flushCompletions(options?: { atTurnEnd?: boolean }): void;
	dispose(): void;
}

function discoverFor(ctx: ExtensionContext): AgentDefinition[] {
	return discoverAgentDefinitions({
		cwd: ctx.cwd,
		agentDir: getAgentDir(),
		includeProject: ctx.isProjectTrusted(),
	});
}

function agentListLines(definitions: AgentDefinition[], hasDefaults: boolean): string {
	return definitions
		.map((d) => {
			const model =
				d.model !== undefined
					? `pinned ${d.model}`
					: hasDefaults
						? "role default or parent unless set"
						: "parent unless set";
			const thinking =
				d.thinking === undefined ? "" : `; thinking: ${d.thinking} (overrides suffix)`;
			const tools = d.tools?.join(", ") ?? "pi defaults: read, bash, edit, write";
			return `- "${d.name}" (${d.source}): ${d.description} [model: ${model}${thinking}; tools: ${tools}]`;
		})
		.join("\n");
}

function bound(text: string): string {
	return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated]` : text;
}

export function boundedText(
	run: {
		status: RunStatus;
		finalText?: string | undefined;
		errorMessage?: string | undefined;
		details?: Pick<DelegationRunDetails, "abortReason">;
	},
	warning?: string,
): string {
	const parts: string[] = [];
	if (run.status === "error") parts.push(run.errorMessage ?? "unknown error");
	if (run.status === "aborted") {
		const reason = run.details?.abortReason;
		parts.push(`Run aborted${reason ? ` (${reason})` : ""}${run.finalText ? ":" : "."}`);
	}
	if (warning) parts.push(`Warning: ${warning}`);
	if (run.finalText) parts.push(run.finalText);
	else if (run.status === "completed") parts.push("(no output)");
	return bound(parts.join("\n\n"));
}

export function createSubagentsExtension(
	options: SubagentsExtensionOptions = {},
): ExtensionFactory {
	// Injected services can keep children alive across reloads, unlike the runner owner.
	const warnings = new WeakMap<ChildHandle, string>();
	return (pi) => createOwner(options, false, warnings).extension(pi);
}

export function createSubagents(
	options: SubagentsExtensionOptions & { service: DelegationService },
): Subagents {
	return createOwner(options, true);
}

interface HeldCompletion {
	outcome: RunOutcome;
	roleName: string;
	child: ChildHandle;
	stopped: boolean;
}

type DeliveryMode = { idle: true } | { idle: false; runContinues: boolean };

function wakes(completion: HeldCompletion): boolean {
	return !completion.stopped && completion.outcome.details.abortReason !== "user";
}

function deliveryOf(mode: DeliveryMode, batchWakes: boolean, index: number): CompletionDelivery {
	if (mode.idle) return !batchWakes ? "appended" : index === 0 ? "wake" : "run";
	return mode.runContinues || batchWakes ? "run" : "appended";
}

function eligibleTurn(event: TurnEndEvent, ctx: ExtensionContext): boolean {
	const stopReason = event.message.role === "assistant" ? event.message.stopReason : undefined;
	return (stopReason === "stop" || stopReason === "toolUse") && ctx.signal?.aborted !== true;
}

function createOwner(
	options: SubagentsExtensionOptions,
	retained: boolean,
	warnings = new WeakMap<ChildHandle, string>(),
): Subagents {
	let parentSessionId: string | undefined;
	let sender: { send: ExtensionAPI["sendMessage"]; isIdle: () => boolean } | undefined;
	let closed = false;
	let flushing = false;
	let flushScheduled = false;
	let wakeDeferred = false;
	let turnEnd: { runContinues: boolean } | undefined;
	let owedWake = false;
	const pending = new Set<HeldCompletion>();

	function runDetails(child: ChildHandle, details: DelegationRunDetails): AgentDetails {
		const modelWarning = warnings.get(child);
		return modelWarning ? { ...details, modelWarning } : details;
	}

	function report(child: ChildHandle, text: string): string {
		const warning = warnings.get(child);
		return warning ? bound(`Warning: ${warning}\n\n${text}`) : text;
	}

	function dispose(): void {
		closed = true;
		sender = undefined;
		pending.clear();
	}

	function parentIdle(): boolean {
		try {
			return sender?.isIdle() ?? false;
		} catch {
			return false;
		}
	}

	function deliver(mode: DeliveryMode): boolean {
		if (flushing || closed || !sender || !(options.canDeliverCompletion?.() ?? true)) return false;
		flushing = true;
		try {
			for (const completion of pending) {
				if (completion.child.snapshot?.collected) pending.delete(completion);
			}
			const batch = [...pending];
			const batchWakes = batch.some(wakes);
			const carrier = mode.idle ? batch.findLast(wakes) : undefined;
			const ordered = carrier ? [...batch.filter((c) => c !== carrier), carrier] : batch;
			let deliveredWake = false;
			for (const [index, completion] of ordered.entries()) {
				if (closed || !sender) break;
				const delivery = deliveryOf(mode, batchWakes, index);
				const { outcome, roleName, child } = completion;
				pending.delete(completion);
				try {
					sender.send(
						{
							customType: SUBAGENT_COMPLETION_MESSAGE,
							content: `Subagent "${roleName}" (${child.sessionId}) ${outcome.status}:\n\n${boundedText(outcome, warnings.get(child))}`,
							display: true,
							details: {
								...runDetails(child, outcome.details),
								delivery,
							} satisfies SubagentCompletionDetails,
						},
						{ triggerTurn: completion === carrier },
					);
					deliveredWake ||= wakes(completion);
				} catch {
					if (!closed) pending.add(completion);
					break;
				}
				if (completion === carrier && parentIdle()) {
					wakeDeferred = true;
					scheduleFlush();
				}
			}
			return deliveredWake;
		} finally {
			flushing = false;
		}
	}

	function flushCompletions(flush: { atTurnEnd?: boolean } = {}): void {
		if (closed) return;
		if (parentIdle()) {
			if (!wakeDeferred) deliver({ idle: true });
			return;
		}
		if (flush.atTurnEnd && turnEnd && deliver({ idle: false, ...turnEnd })) owedWake = true;
	}

	function scheduleFlush(): void {
		if (closed || flushScheduled) return;
		flushScheduled = true;
		setTimeout(() => {
			flushScheduled = false;
			wakeDeferred = false;
			flushCompletions();
		}, 0);
	}

	const extension: ExtensionFactory = (pi) => {
		const binding = { send: pi.sendMessage, isIdle: () => false };
		const delegationRoot = options.delegationRoot ?? defaultDelegationRoot();
		const scope = options.scope ?? DEFAULT_SCOPE;
		const isEnabled = () => !closed && (options.isEnabled?.() ?? true);
		const isAgentEnabled = (name: string) => options.isAgentEnabled?.(name) ?? true;
		const agentDisabled = (name: string) => `Subagent "${name}" is disabled.`;
		const erroredRunDetails = new Map<string, AgentDetails>();
		pi.on("tool_result", (event) => {
			const details = erroredRunDetails.get(event.toolCallId);
			if (details === undefined) return undefined;
			erroredRunDetails.delete(event.toolCallId);
			return event.isError ? { details } : undefined;
		});
		pi.on("turn_end", (event, ctx) => {
			erroredRunDetails.clear();
			registerAgentTool(ctx);
			const runContinues =
				event.message.role === "assistant" && event.message.stopReason === "toolUse";
			turnEnd = eligibleTurn(event, ctx) ? { runContinues } : undefined;
			if (turnEnd && deliver({ idle: false, ...turnEnd })) return { continue: true };
			return undefined;
		});
		let refreshDefaults: (() => void) | undefined;
		pi.on("turn_start", () => {
			// Pi already captured the tool declaration. Only execution defaults can change now.
			refreshDefaults?.();
			turnEnd = undefined;
			owedWake = false;
			wakeDeferred = false;
		});
		pi.on("agent_end", () => {
			turnEnd = undefined;
		});
		pi.on("agent_before_settle", () => {
			const wake = deliver({ idle: false, runContinues: owedWake }) || owedWake;
			owedWake = false;
			return wake ? { continue: true } : undefined;
		});
		pi.on("agent_settled", (event) => {
			turnEnd = undefined;
			owedWake = false;
			if (event.aborted) for (const completion of pending) completion.stopped = true;
			scheduleFlush();
		});
		pi.on("session_compact", () => scheduleFlush());
		pi.on("session_compact_failed", () => scheduleFlush());
		pi.on("session_tree", () => scheduleFlush());
		pi.on("session_shutdown", async (event, ctx) => {
			if (sender === binding) sender = undefined;
			if (!retained || event.reason !== "reload") dispose();
			erroredRunDetails.clear();
			const service = fallbackService;
			if (!service) return;
			fallbackService = undefined;
			await service.disposeChildrenOf(ctx.sessionManager.getSessionId());
		});

		let latestCtx: ExtensionContext | undefined;
		let fallbackService: DelegationService | undefined;
		function serviceFor(ctx: ExtensionContext): DelegationService {
			if (closed || parentSessionId !== ctx.sessionManager.getSessionId())
				throw new Error("Subagent session is unavailable");
			latestCtx = ctx;
			if (options.service) return options.service;
			fallbackService ??= createDelegationService({
				resolveParent: (sessionId) =>
					latestCtx && sessionId === latestCtx.sessionManager.getSessionId()
						? latestCtx
						: undefined,
				delegationRoot,
				scope,
			});
			return fallbackService;
		}

		function registerAgentTool(sessionCtx: ExtensionContext): void {
			const definitions = discoverFor(sessionCtx).filter((d) => isAgentEnabled(d.name));
			const known = agentListLines(definitions, !!options.defaults);
			const defaults = new Map<string, AgentDefaults | undefined>();
			refreshDefaults = () => {
				defaults.clear();
				if (!options.defaults) return;
				for (const { name } of definitions) {
					try {
						defaults.set(name, structuredClone(options.defaults(name)));
					} catch {
						// Leave only this role absent. A successful undefined means inherit.
					}
				}
			};

			pi.registerTool({
				name: "Agent",
				label: "Agent",
				description: `Delegate a task to a specialized subagent with its own isolated context window.
The subagent works autonomously and non-interactively: give it one complete, self-contained task
(everything it must know goes in the task text) and it returns a final report. Issue several Agent
calls in ONE message to run subagents in parallel; sequence dependent steps yourself across turns.
Set run_in_background for long tasks: you get the session id immediately, and the subagent's report
is delivered to you automatically, before your next step while you work or as a new turn when you
are idle. Do not poll get_subagent_result or sleep to wait; to wait, end your turn. Use
get_subagent_result only to check a run's status or re-read a finished report. Omit model or use
"default" for role defaults (otherwise parent). Use "inherit" or "parent" to bypass role defaults for each
unpinned field, including thinking when only the model is pinned. Set model to choose another available model for an unpinned agent; a
definition's pinned model always wins, ignoring the invocation model and its suffix. A model
reference with no whole-reference match may end in
:<thinking> (${THINKING_LEVELS.join(", ")}). Whole-reference matches keep their meaning.
An informal name such as "opus" or "anthropic/sonnet 4.5" resolves to the newest model of the one
family it names; a name matching several providers, families or sizes fails and lists the
candidates as provider/id, so retry with one of them or ask the user. Explicit
definition thinking overrides a suffix; otherwise thinking follows role defaults (unless bypassed) then parent. Pi clamps thinking to model capabilities.
Subagents cannot call MCP tools (mcp__*, tool_search, the MCP resource tools): call those yourself and put what the
subagent needs in the task.

Available subagent types:
${known}`,
				parameters: Type.Object({
					subagent_type: Type.String({
						description: 'The agent definition to run, e.g. "scout"',
					}),
					task: Type.String({
						description: "The complete, self-contained task for the subagent",
					}),
					model: Type.Optional(
						Type.String({
							description:
								'Omit or use "default" for role defaults; "inherit"/"parent" inherits each unpinned field, including thinking with a pinned model. Otherwise an available model for an unpinned agent: "provider/id" or "provider/id:thinking" (a bare id, id prefix or informal name like "opus" also works). Whole-reference matches win; a pinned model ignores other model references and their suffixes, and definition thinking overrides a suffix.',
						}),
					),
					run_in_background: Type.Optional(
						Type.Boolean({
							description: "Do not wait: return the child session id immediately",
						}),
					),
				}),
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					if (!isEnabled()) throw new Error("Subagents are disabled in this session.");
					if (!isAgentEnabled(params.subagent_type)) {
						throw new Error(agentDisabled(params.subagent_type));
					}
					const definition = definitions.find((d) => d.name === params.subagent_type);
					if (!definition) {
						throw new Error(
							`Unknown subagent type "${params.subagent_type}". Available:\n${known}`,
						);
					}
					if (options.defaults && !defaults.has(definition.name)) {
						throw new Error(
							`Could not snapshot defaults for Agent "${definition.name}". Delegation stopped.`,
						);
					}
					const service = serviceFor(ctx);
					const roleDefaults = defaults.get(definition.name);
					const mapping = toSpawnMapping(definition, {
						cwd: ctx.cwd,
						availableModels: options.availableModels
							? options.availableModels(ctx)
							: ctx.modelRegistry.getAvailable(),
						...(roleDefaults ? { defaults: roleDefaults } : {}),
						...(params.model !== undefined ? { model: params.model } : {}),
					});
					const child = await service.createChild({
						parent: ctx.sessionManager.getSessionId(),
						visibility: "hidden",
						info: {
							createdBy: "tool:Agent",
							roleName: definition.name,
							roleSource: definition.source,
							...(params.run_in_background ? { detached: true } : {}),
						},
						session: mapping.session,
					});

					const enabled = isEnabled();
					if (!enabled || !isAgentEnabled(definition.name)) {
						await child.dispose();
						throw new Error(
							enabled ? agentDisabled(definition.name) : "Subagents are disabled in this session.",
						);
					}

					if (mapping.modelWarning) warnings.set(child, mapping.modelWarning);
					let dequeued = false;
					const run = child.runQueued(params.task, {
						...(mapping.maxTurns !== undefined ? { maxTurns: mapping.maxTurns } : {}),
						...(!params.run_in_background && signal !== undefined ? { signal } : {}),
						onUpdate: (details) => {
							if (!dequeued) {
								dequeued = true;
								if (!isAgentEnabled(definition.name))
									void child.abort(agentDisabled(definition.name)).catch(() => {});
							}
							onUpdate?.({
								content: [{ type: "text", text: report(child, details.status) }],
								details: runDetails(child, details),
							});
						},
					});

					if (params.run_in_background) {
						run
							.then((outcome) => {
								if (closed) return;
								pending.add({ outcome, roleName: definition.name, child, stopped: false });
								flushCompletions();
							})
							.catch(() => {});
						const details = child.snapshot?.details;
						if (details === undefined) {
							throw new Error("pi-delegation invariant violated: no run snapshot after runQueued");
						}
						return {
							content: [
								{
									type: "text",
									text: report(
										child,
										`Started "${definition.name}" in the background: ${child.sessionId}`,
									),
								},
							],
							details: runDetails(child, details),
						};
					}

					const outcome = await run;
					const disabled = outcome.details.abortReason === agentDisabled(definition.name);
					if (disabled || outcome.status === "error") {
						erroredRunDetails.set(toolCallId, runDetails(child, outcome.details));
						const warning = warnings.get(child);
						if (disabled) {
							throw new Error(
								boundedText(
									{ status: "error", errorMessage: agentDisabled(definition.name) },
									warning,
								),
							);
						}
						throw new Error(
							`Subagent "${definition.name}" (${child.sessionId}) failed: ${boundedText(outcome, warning)}`,
						);
					}
					return {
						content: [{ type: "text", text: boundedText(outcome, warnings.get(child)) }],
						details: runDetails(child, outcome.details),
					};
				},
			});
		}

		pi.on("before_agent_start", (event, ctx) => {
			if (event.messageType === "user")
				for (const completion of pending) completion.stopped = false;
			registerAgentTool(ctx);
		});

		pi.on("session_start", (_event, sessionCtx) => {
			const sessionId = sessionCtx.sessionManager.getSessionId();
			if (parentSessionId !== undefined && parentSessionId !== sessionId)
				throw new Error("Subagents belong to a different session");
			parentSessionId ??= sessionId;
			binding.isIdle = () => sessionCtx.isIdle();
			if (!closed) sender = binding;
			registerAgentTool(sessionCtx);
			pi.registerTool({
				name: "get_subagent_result",
				label: "Get subagent result",
				description:
					"Collect the result or current status of a subagent started with Agent (typically one started with run_in_background).",
				parameters: Type.Object({
					session_id: Type.String({ description: "The child session id returned by Agent" }),
				}),
				async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
					const service = serviceFor(ctx);
					const found = service.findChild(params.session_id);
					const child =
						found?.record.parentSessionId === ctx.sessionManager.getSessionId() ? found : undefined;
					if (!child) {
						const transcript = deriveChildSessionFile(
							delegationRoot,
							scope,
							ctx.sessionManager.getSessionId(),
							params.session_id,
						);
						throw new Error(
							`Unknown subagent session ${params.session_id}. If the host restarted, the in-memory run registry was lost${
								transcript
									? `; the transcript survives at ${transcript}`
									: " and no transcript was found for it under this session"
							}.`,
						);
					}
					const snapshot = child.collectResult();
					if (!snapshot) {
						return {
							content: [{ type: "text", text: "The subagent has not been given a task yet." }],
							details: {},
						};
					}
					const status = snapshot.status;
					if (status === "queued" || status === "running") {
						return {
							content: [
								{
									type: "text",
									text: report(
										child,
										`Still ${status}. Its report is delivered to you automatically when it finishes: continue with other work or end your turn instead of polling.`,
									),
								},
							],
							details: runDetails(child, snapshot.details),
						};
					}
					return {
						content: [
							{
								type: "text",
								text:
									(status === "error" ? "Run error: " : "") +
									boundedText({ ...snapshot, status }, warnings.get(child)),
							},
						],
						details: runDetails(child, snapshot.details),
					};
				},
			});

			if (!isEnabled()) {
				pi.setActiveTools(
					pi
						.getActiveTools()
						.filter((name) => !RECURSION_GUARD_TOOLS.some((toolName) => toolName === name)),
				);
			}
			flushCompletions();
		});
	};
	return { extension, flushCompletions, dispose };
}
