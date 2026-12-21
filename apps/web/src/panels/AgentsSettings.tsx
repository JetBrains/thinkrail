import {
	SUBAGENT_EDITOR_PROTOCOL_VERSION,
	type SubagentDefinitionEntry,
	type SubagentDefinitions,
	type SubagentDraft,
	type SubagentStarters,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useEffect, useState } from "react";
import { SettingsPage } from "@/settingsKit";
import {
	selectActiveRepoWorkspaceId,
	selectActiveSubagentProjectTrust,
	selectActiveWorkspace,
	toast,
	useAppStore,
} from "@/store";
import { errorText, getTransport } from "@/transport";
import { AgentDetail, type AgentTarget, type NewAgentSeed } from "./AgentDetail";
import { AgentGeneratePage, AgentImportPage } from "./AgentStarters";
import { type AgentDefinitionsRead, AgentsList, agentListRowId } from "./AgentsList";
import { AvailableAgents } from "./AvailableAgents";
import { BLANK_DRAFT, problemText, uniqueName } from "./agentDraft";

type View =
	| { kind: "list" }
	| { kind: "agent"; target: AgentTarget; returnTo: string }
	| { kind: "generate" }
	| { kind: "import" };

const NEW_ROW = "agents-new";

function useAgentDefinitions(
	workspaceId: string | undefined,
	trusted: boolean,
	welcomeGeneration: number,
): { read: AgentDefinitionsRead; refresh: () => void } {
	const [version, setVersion] = useState(0);
	const key = JSON.stringify([workspaceId, trusted, welcomeGeneration, version]);
	const [loaded, setLoaded] = useState<{ key: string; read: AgentDefinitionsRead } | null>(null);
	useEffect(() => {
		let active = true;
		getTransport()
			.request("subagent.definitions", workspaceId ? { workspaceId } : {})
			.then(
				(definitions) => {
					if (active) setLoaded({ key, read: definitions });
				},
				() => {
					if (active) setLoaded({ key, read: "failed" });
				},
			);
		return () => {
			active = false;
		};
	}, [key, workspaceId]);
	useEffect(() => {
		const onFocus = () => setVersion((value) => value + 1);
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);
	const fresh = loaded?.key === key ? loaded.read : null;
	const stale = loaded && typeof loaded.read === "object" ? loaded.read : null;
	return {
		read: fresh ?? stale ?? "loading",
		refresh: () => setVersion((value) => value + 1),
	};
}

function useStarters(workspaceId: string | undefined, version: number) {
	const key = JSON.stringify([workspaceId, version]);
	const [loaded, setLoaded] = useState<{
		key: string;
		starters: SubagentStarters | "failed";
	} | null>(null);
	useEffect(() => {
		let active = true;
		getTransport()
			.request("subagent.starters", workspaceId ? { workspaceId } : {})
			.then(
				(starters) => {
					if (active) setLoaded({ key, starters });
				},
				() => {
					if (active) setLoaded({ key, starters: "failed" });
				},
			);
		return () => {
			active = false;
		};
	}, [key, workspaceId]);
	return loaded?.key === key ? loaded.starters : "loading";
}

export function AgentsSettings() {
	const t = useT();
	const protocolVersion = useAppStore((state) => state.protocolVersion);
	if ((protocolVersion ?? 0) < SUBAGENT_EDITOR_PROTOCOL_VERSION)
		return (
			<SettingsPage
				testId="settings-agents"
				title={t("settings.nav.agents")}
				description={t("settings.agents.legacyDescription")}
			>
				<AvailableAgents />
			</SettingsPage>
		);
	return <AgentsEditor />;
}

function AgentsEditor() {
	const t = useT();
	const workspaceId = useAppStore(selectActiveRepoWorkspaceId);
	const workspace = useAppStore(selectActiveWorkspace);
	const trusted = useAppStore(selectActiveSubagentProjectTrust) === "granted";
	const welcomeGeneration = useAppStore((state) => state.welcomeGeneration);
	const disabledNames = useAppStore((state) => state.disabledSubagents);
	const { read, refresh } = useAgentDefinitions(workspaceId, trusted, welcomeGeneration);
	const [view, setView] = useState<View>({ kind: "list" });
	const [startersVersion, setStartersVersion] = useState(0);
	const starters = useStarters(workspaceId, startersVersion);
	const [generating, setGenerating] = useState(false);
	const [generateError, setGenerateError] = useState<string | null>(null);
	const definitions: SubagentDefinitions | null = typeof read === "object" ? read : null;
	const names = new Set(definitions?.agents.map((entry) => entry.name) ?? []);
	const toList = () => setView({ kind: "list" });
	const back = (returnTo: string) => ({
		label: t("settings.nav.agents"),
		onBack: toList,
		returnTo,
	});
	const startNew = (seed: NewAgentSeed) =>
		setView({ kind: "agent", target: { kind: "new", seed }, returnTo: NEW_ROW });

	const toggle = (name: string, enabled: boolean) => {
		getTransport()
			.request("subagent.setEnabled", { name, enabled })
			.catch((err: unknown) => toast.error(errorText(err), t("settings.subagents.saveFailed")));
	};

	const open = (entry: SubagentDefinitionEntry) =>
		setView({
			kind: "agent",
			target: entry.path
				? { kind: "file", path: entry.path }
				: { kind: "builtin", name: entry.name },
			returnTo: agentListRowId(entry),
		});

	const fromTemplate = (template: SubagentDraft) =>
		startNew({
			draft: {
				...template,
				name: names.has(template.name) ? uniqueName(template.name, names) : template.name,
			},
			scope: "personal",
		});

	const generate = (description: string) => {
		setGenerating(true);
		setGenerateError(null);
		getTransport()
			.request(
				"subagent.generate",
				{ ...(workspaceId ? { workspaceId } : {}), description },
				{ timeoutMs: 90_000 },
			)
			.then(
				(result) => {
					setGenerating(false);
					if (!result.draft) {
						setGenerateError(result.problems.map((problem) => problemText(t, problem)).join(" "));
						return;
					}
					startNew({ draft: result.draft, scope: "personal", problems: result.problems });
				},
				(err: unknown) => {
					setGenerating(false);
					setGenerateError(errorText(err));
				},
			);
	};

	if (view.kind === "agent") {
		const target = view.target;
		return (
			<AgentDetail
				key={target.kind === "file" ? target.path : target.kind === "builtin" ? target.name : "new"}
				target={target}
				workspaceId={workspaceId}
				definitions={definitions}
				worktreePath={workspace?.worktreePath}
				ceilingOverride={workspace?.subagentCeilingOverride}
				back={back(view.returnTo)}
				onSaved={(path) => {
					refresh();
					setView({
						kind: "agent",
						target: { kind: "file", path },
						returnTo: agentListRowId({ name: "", path }),
					});
				}}
				onDeleted={() => {
					refresh();
					toList();
				}}
				onDuplicate={startNew}
			/>
		);
	}
	if (view.kind === "generate")
		return (
			<AgentGeneratePage
				back={back(NEW_ROW)}
				busy={generating}
				error={generateError}
				onGenerate={generate}
			/>
		);
	if (view.kind === "import")
		return (
			<AgentImportPage
				back={back(NEW_ROW)}
				starters={starters}
				onImport={(candidate) => {
					if (!candidate.draft) return;
					startNew({
						draft: candidate.draft,
						scope: candidate.origin === "project" && workspaceId ? "project" : "personal",
						dropped: candidate.dropped,
					});
				}}
			/>
		);
	return (
		<AgentsList
			read={read}
			disabledNames={disabledNames}
			hasWorkspace={workspaceId !== undefined}
			menu={{
				templates: typeof starters === "object" ? starters.templates : [],
				onBlank: () => startNew({ draft: BLANK_DRAFT, scope: "personal" }),
				onTemplate: fromTemplate,
				onGenerate: () => {
					setGenerateError(null);
					setView({ kind: "generate" });
				},
				onImport: () => {
					setStartersVersion((value) => value + 1);
					setView({ kind: "import" });
				},
			}}
			onOpen={open}
			onToggle={toggle}
			onRefresh={() => {
				refresh();
				setStartersVersion((value) => value + 1);
			}}
		/>
	);
}
