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
	type RunSnapshot,
	type RunStatus,
} from "pi-delegation";
import { Type } from "typebox";
import { type AgentDefinition, discoverAgentDefinitions, MAX_MINUTES_LIMIT } from "./definitions";
import { toSpawnMapping } from "./mapping";
import {
	type Allowance,
	type Ceiling,
	type DeriveToolsOptions,
	definitionProfile,
	deriveTools,
	describeAgents,
	describeAllowance,
	PURE_PI_CEILING,
	resolveProfile,
	rootAllowance,
	SUBAGENT_TOOLS,
	withoutNesting,
} from "./profile";
import { createReadOnlyBashGuard } from "./readOnlyBash";
import { THINKING_LEVELS } from "./thinking";
import { armTimeLimit } from "./timeLimit";

export const SUBAGENT_COMPLETION_MESSAGE = "subagent-completion";

export type CompletionDelivery = "wake" | "run" | "appended";

export type SubagentCompletionDetails = DelegationRunDetails & { delivery?: CompletionDelivery };

const MAX_RESULT_CHARS = 50_000;

export interface SubagentsExtensionOptions {
	service?: DelegationService;
	delegationRoot?: string;
	scope?: string;
	isEnabled?: () => boolean;
	isAgentEnabled?: (name: string) => boolean;
	canDeliverCompletion?: () => boolean;
	availableModels?: (ctx: ExtensionContext) => readonly Pick<Model<string>, "provider" | "id">[];
	ceiling?: () => Ceiling;
	readOnlyTools?: readonly string[];
	readOnlyBashGuard?: boolean;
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

function agentLine(d: AgentDefinition, derive: DeriveToolsOptions): string {
	const profile = definitionProfile(d);
	const model = d.model === undefined ? "parent unless set" : `pinned ${d.model}`;
	const thinking = d.thinking === undefined ? "" : `; thinking: ${d.thinking} (overrides suffix)`;
	const { tools } = deriveTools(
		{ ...profile, spawn: { ...profile.spawn, depth: 0 }, backgroundCommands: false },
		d.tools,
		{ ...derive, keepBase: d.access === undefined },
	);
	const toolText =
		tools
			?.map((tool) =>
				tool === "bash" && profile.access === "read-only" ? "bash (read-only commands)" : tool,
			)
			.join(", ") ?? "pi defaults: read, bash, edit, write";
	const { depth, agents } = profile.spawn;
	const spawns =
		depth === 0 ? "none" : `${depth} level${depth === 1 ? "" : "s"} (${describeAgents(agents)})`;
	const relation = profile.relation === "fork" ? "; relation: fork" : "";
	const background = profile.backgroundCommands ? "on" : "off";
	return `- "${d.name}" (${d.source}): ${d.description} [model: ${model}${thinking}${relation}; access: ${profile.access}; spawns: ${spawns}; background commands: ${background}; tools: ${toolText}]`;
}

function agentListLines(definitions: AgentDefinition[], derive: DeriveToolsOptions): string {
	return definitions.map((d) => agentLine(d, derive)).join("\n");
}

function spawnRefusal(name: string, allowance: Allowance): string | undefined {
	const agents = allowance.agents;
	if (agents === "all" || agents.includes(name)) return undefined;
	const setBy = allowance.setBy.spawn_agents === "parent" ? "your parent" : "the user's settings";
	return `Refused: subagent_type "${name}" is outside this agent's spawn_agents (${describeAgents(agents)}, set by ${setBy}). Do not retry with another type; use one of them or do the step yourself.`;
}

export function boundedText(run: {
	status: RunStatus;
	finalText?: string | undefined;
	errorMessage?: string | undefined;
}): string {
	const text =
		run.status === "error"
			? `${run.errorMessage ?? "unknown error"}${run.finalText ? `\n\n${run.finalText}` : ""}`
			: (run.finalText ?? (run.status === "completed" ? "(no output)" : `Run ${run.status}.`));
	return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated]` : text;
}

function pulledReport(snapshot: RunSnapshot & { status: RunStatus }): string {
	const report = boundedText(snapshot);
	if (snapshot.status === "error") return `Run error: ${report}`;
	if (snapshot.status !== "aborted") return report;
	const reason = snapshot.details.abortReason ? ` (${snapshot.details.abortReason})` : "";
	return snapshot.finalText ? `Run aborted${reason}:\n\n${report}` : `Run aborted${reason}.`;
}

export function createSubagentsExtension(
	options: SubagentsExtensionOptions = {},
): ExtensionFactory {
	return (pi) => createOwner(options, false).extension(pi);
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

function createOwner(options: SubagentsExtensionOptions, retained: boolean): Subagents {
	let parentSessionId: string | undefined;
	let sender: { send: ExtensionAPI["sendMessage"]; isIdle: () => boolean } | undefined;
	let closed = false;
	let flushing = false;
	let flushScheduled = false;
	let wakeDeferred = false;
	let turnEnd: { runContinues: boolean } | undefined;
	let owedWake = false;
	const pending = new Set<HeldCompletion>();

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
							content: `Subagent "${roleName}" (${child.sessionId}) ${outcome.status}:\n\n${boundedText(outcome)}`,
							display: true,
							details: { ...outcome.details, delivery } satisfies SubagentCompletionDetails,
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
		const allowanceNow = () =>
			rootAllowance(withoutNesting(options.ceiling?.() ?? PURE_PI_CEILING));
		const derive: DeriveToolsOptions = {
			...(options.readOnlyTools !== undefined ? { readOnlyTools: options.readOnlyTools } : {}),
			guardedBash: options.service === undefined || options.readOnlyBashGuard === true,
		};
		const agentDisabled = (name: string) => `Subagent "${name}" is disabled.`;
		const erroredRunDetails = new Map<string, DelegationRunDetails>();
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
		pi.on("turn_start", () => {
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
				childBaseExtensionFactories: [
					createReadOnlyBashGuard((sessionId) => fallbackService?.findChild(sessionId)),
				],
			});
			return fallbackService;
		}

		function registerAgentTool(sessionCtx: ExtensionContext): void {
			const advertised = allowanceNow();
			const definitions = discoverFor(sessionCtx).filter(
				(d) =>
					isAgentEnabled(d.name) &&
					(advertised.agents === "all" || advertised.agents.includes(d.name)),
			);
			const known = agentListLines(definitions, derive);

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
get_subagent_result only to check a run's status or re-read a finished report. Leave model out to
run on your own model. Set model only to choose another available model for an unpinned agent; a
definition's pinned model always wins, ignoring the invocation model and its suffix. A model
reference with no whole-reference match may end in
:<thinking> (${THINKING_LEVELS.join(", ")}). Whole-reference matches keep their meaning.
An informal name such as "opus" or "anthropic/sonnet 4.5" resolves to the newest model of the one
family it names; a name matching several providers, families or sizes fails and lists the
candidates as provider/id, so retry with one of them or ask the user. Explicit
definition thinking overrides a suffix; without either, thinking inherits the parent. Pi clamps thinking to model capabilities.
Subagents cannot call MCP tools (mcp__*, tool_search, the MCP resource tools): call those yourself and put what the
subagent needs in the task.
Each type below lists its default capabilities. A call may override them: relation ("worker" starts
fresh; "fork" starts from a copy of this conversation up to this call, so the task needs only the new
instruction), access ("read-only" or "edit"), spawn_depth and spawn_agents (whether and which
subagents it may start), background_commands, max_turns, and max_minutes (told to wrap up at the
limit, stopped a minute later). A call may grant more than a type's default but never more than your
allowance, the last line below: a value above it is refused and must not be retried, while a default
above it is lowered silently. A read-only subagent's bash runs only read-only commands.

Available subagent types:
${known}

Your allowance for a subagent: ${describeAllowance(advertised)}.`,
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
								'Leave out to use the parent model. Otherwise an available model for an unpinned agent: "provider/id" or "provider/id:thinking" (a bare id, id prefix or informal name like "opus" also works). Whole-reference matches win; a definition pin ignores this value, and definition thinking overrides a suffix.',
						}),
					),
					run_in_background: Type.Optional(
						Type.Boolean({
							description: "Do not wait: return the child session id immediately",
						}),
					),
					relation: Type.Optional(
						Type.Enum(["worker", "fork", "peer"], {
							type: "string",
							description:
								'"worker" starts with a fresh context; "fork" starts from a copy of this conversation up to this call. "peer" is not available yet.',
						}),
					),
					access: Type.Optional(
						Type.Enum(["read-only", "edit", "isolated"], {
							type: "string",
							description:
								'"read-only" cannot change files; "edit" can. "isolated" is not available yet.',
						}),
					),
					spawn_depth: Type.Optional(
						Type.Integer({
							minimum: 0,
							description: "Levels of subagents this subagent may start below itself; 0 = none",
						}),
					),
					spawn_agents: Type.Optional(
						Type.Array(Type.String(), {
							description: "The agent types this subagent may start",
						}),
					),
					background_commands: Type.Optional(
						Type.Boolean({ description: "Whether this subagent may run background commands" }),
					),
					max_turns: Type.Optional(
						Type.Integer({ minimum: 1, description: "Stop this subagent after this many turns" }),
					),
					max_minutes: Type.Optional(
						Type.Number({
							exclusiveMinimum: 0,
							maximum: MAX_MINUTES_LIMIT,
							description: "Tell this subagent to wrap up after this many minutes",
						}),
					),
				}),
				async execute(toolCallId, params, signal, onUpdate, ctx) {
					if (!isEnabled()) throw new Error("Subagents are disabled in this session.");
					if (!isAgentEnabled(params.subagent_type)) {
						throw new Error(agentDisabled(params.subagent_type));
					}
					const allowance = allowanceNow();
					const outsideSpawnList = spawnRefusal(params.subagent_type, allowance);
					if (outsideSpawnList) throw new Error(outsideSpawnList);
					const definition = definitions.find((d) => d.name === params.subagent_type);
					if (!definition) {
						throw new Error(
							`Unknown subagent type "${params.subagent_type}". Available:\n${agentListLines(definitions, derive)}`,
						);
					}
					const resolved = resolveProfile(
						definitionProfile(definition),
						{
							...(params.relation !== undefined ? { relation: params.relation } : {}),
							...(params.access !== undefined ? { access: params.access } : {}),
							...(params.spawn_depth !== undefined ? { spawnDepth: params.spawn_depth } : {}),
							...(params.spawn_agents !== undefined ? { spawnAgents: params.spawn_agents } : {}),
							...(params.background_commands !== undefined
								? { backgroundCommands: params.background_commands }
								: {}),
							...(params.max_turns !== undefined ? { maxTurns: params.max_turns } : {}),
							...(params.max_minutes !== undefined ? { maxMinutes: params.max_minutes } : {}),
						},
						allowance,
					);
					if ("refusal" in resolved) throw new Error(resolved.refusal);
					const profile = resolved.effective;
					const service = serviceFor(ctx);
					const mapping = toSpawnMapping(definition, {
						cwd: ctx.cwd,
						availableModels: options.availableModels
							? options.availableModels(ctx)
							: ctx.modelRegistry.getAvailable(),
						...(params.model !== undefined ? { model: params.model } : {}),
						profile,
						...derive,
					});
					const parentSessionId = ctx.sessionManager.getSessionId();
					const history =
						profile.relation === "fork"
							? await service.captureHistory({
									kind: "session",
									sessionId: parentSessionId,
									sessionManager: ctx.sessionManager,
									cut: { kind: "before-tool-call", toolCallId },
								})
							: undefined;
					const child = await service.createChild({
						parent: parentSessionId,
						visibility: "hidden",
						...(history ? { origin: { kind: "fork-captured", history } } : {}),
						info: {
							createdBy: "tool:Agent",
							roleName: definition.name,
							roleSource: definition.source,
							...(params.run_in_background ? { detached: true } : {}),
							profile,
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

					let dequeued = false;
					let disarmTimeLimit: (() => void) | undefined;
					const minutes = profile.budget.minutes;
					const run = child.runQueued(params.task, {
						...(mapping.maxTurns !== undefined ? { maxTurns: mapping.maxTurns } : {}),
						...(!params.run_in_background && signal !== undefined ? { signal } : {}),
						onUpdate: (details) => {
							if (!dequeued) {
								dequeued = true;
								if (!isAgentEnabled(definition.name))
									void child.abort(agentDisabled(definition.name)).catch(() => {});
								else if (minutes !== undefined) disarmTimeLimit = armTimeLimit(child, minutes);
							}
							onUpdate?.({ content: [{ type: "text", text: details.status }], details });
						},
					});
					const settleTimeLimit = () => disarmTimeLimit?.();
					void run.then(settleTimeLimit, settleTimeLimit);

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
									text: `Started "${definition.name}" in the background: ${child.sessionId}`,
								},
							],
							details,
						};
					}

					const outcome = await run;
					if (outcome.details.abortReason === agentDisabled(definition.name)) {
						throw new Error(agentDisabled(definition.name));
					}
					if (outcome.status === "error") {
						erroredRunDetails.set(toolCallId, outcome.details);
						throw new Error(
							`Subagent "${definition.name}" (${child.sessionId}) failed: ${boundedText(outcome)}`,
						);
					}
					return {
						content: [{ type: "text", text: boundedText(outcome) }],
						details: outcome.details,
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
									text: `Still ${status}. Its report is delivered to you automatically when it finishes: continue with other work or end your turn instead of polling.`,
								},
							],
							details: snapshot.details,
						};
					}
					return {
						content: [{ type: "text", text: pulledReport({ ...snapshot, status }) }],
						details: snapshot.details,
					};
				},
			});

			if (!isEnabled()) {
				pi.setActiveTools(
					pi
						.getActiveTools()
						.filter((name) => !SUBAGENT_TOOLS.some((toolName) => toolName === name)),
				);
			}
			flushCompletions();
		});
	};
	return { extension, flushCompletions, dispose };
}
