import type {
	AuthoringReload,
	AuthoringTargets,
	RepeatDrafts,
	RepeatPick,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorText, getTransport } from "@/transport";
import { isNativeCommandName } from "./nativeCommands";
import { RepeatHint } from "./RepeatHint";
import { RuleEditorDialog } from "./RuleEditorDialog";
import { baseName, savedCommand } from "./repeatSaves";
import { SkillEditorDialog } from "./SkillEditorDialog";
import { TemplateEditorDialog } from "./TemplateEditorDialog";
import {
	type RepeatHintLocation,
	type SentPrompt,
	useRepeatHint,
	useRepeatHintEnabled,
} from "./useRepeatHint";

interface SaveOrigin {
	drafts: RepeatDrafts;
	draft: string;
	scope: string;
	sentSeq: number | undefined;
	sent: boolean;
	location: RepeatHintLocation;
	variables: readonly string[];
}

const locationKey = (location: RepeatHintLocation) =>
	[location.sessionId, location.workspaceId, location.projectId, location.baseRef]
		.map((part) => part ?? "")
		.join("|");

/** Whether typing `head` reaches pi: a name with a space splits, and native commands win. */
function runsAsTyped(head: string): boolean {
	return !/\s/.test(head) && !isNativeCommandName(head.slice(1));
}

/**
 * The repeat hint above a composer and its three save editors. `onUseCommand` puts the saved command
 * into the composer; it runs only before the text was sent and only once the command can expand —
 * with a chat (`location.sessionId`) that means its resources reloaded.
 */
export function RepeatHintSlot({
	draft,
	location,
	lastSent,
	onUseCommand,
	onCommandsChanged,
	className,
}: {
	draft: string;
	location: RepeatHintLocation;
	lastSent: SentPrompt | null;
	onUseCommand: (command: string) => void;
	onCommandsChanged?: () => void;
	className?: string | undefined;
}) {
	const t = useT();
	const enabled = useRepeatHintEnabled();
	const hint = useRepeatHint({ enabled, draft, location, lastSent });
	const [editing, setEditing] = useState<RepeatPick | null>(null);
	const [targets, setTargets] = useState<AuthoringTargets | null>(null);
	const [targetsError, setTargetsError] = useState<string | null>(null);
	const { workspaceId, sessionId } = location;

	useEffect(() => {
		if (editing === null) return;
		let cancelled = false;
		setTargets(null);
		setTargetsError(null);
		getTransport()
			.request("authoring.targets", workspaceId ? { workspaceId } : {})
			.then((next) => {
				if (!cancelled) setTargets(next);
			})
			.catch((err: unknown) => {
				if (!cancelled) setTargetsError(errorText(err));
			});
		return () => {
			cancelled = true;
		};
	}, [editing, workspaceId]);

	const match = hint.match;
	const [origin, setOrigin] = useState<SaveOrigin | null>(null);
	const drafts = origin?.drafts;
	const skillDraft = useMemo(
		() =>
			drafts
				? { name: drafts.name, description: drafts.description, body: drafts.skillBody }
				: { name: "", description: "", body: "" },
		[drafts],
	);
	const templateDraft = useMemo(
		() =>
			drafts && drafts.templateBody !== null
				? {
						name: drafts.name,
						description: drafts.description,
						argumentHint: drafts.argumentHint,
						body: drafts.templateBody,
					}
				: undefined,
		[drafts],
	);

	const scope = locationKey(location);
	const sentSeq = lastSent?.seq;
	const latest = useRef({ draft, scope, sentSeq });
	useEffect(() => {
		latest.current = { draft, scope, sentSeq };
	});
	const openEditor = (kind: RepeatPick) => {
		if (!match) return;
		setOrigin({
			drafts: match.drafts,
			draft: hint.matchText ?? draft,
			scope,
			sentSeq,
			sent: hint.sent,
			location,
			variables: match.variables,
		});
		setEditing(kind);
	};

	const refreshes = (reload: AuthoringReload) =>
		reload === "reloaded" || reload === "unavailable" || !sessionId;

	const runsSavedFile = async (
		kind: RepeatPick,
		name: string,
		path: string,
		reload: AuthoringReload,
		at: RepeatHintLocation,
	) => {
		const head = savedCommand(kind, name, []);
		if (!head || !runsAsTyped(head)) return false;
		if (at.sessionId) return reload === "reloaded";
		const projectId = at.projectId;
		if (!projectId) return false;
		const where = { projectId, ...(at.baseRef ? { baseRef: at.baseRef } : {}) };
		const runs =
			kind === "skill"
				? getTransport()
						.request("skill.list", where)
						.then((commands) => commands.find((c) => c.name === `skill:${name}`)?.sourceInfo.path)
				: getTransport()
						.request("template.list", where)
						.then(({ templates }) => templates.find((info) => info.name === name)?.filePath);
		return runs.then((found) => found === path).catch(() => false);
	};

	const finish = async (
		from: SaveOrigin,
		kind: RepeatPick,
		name: string,
		path: string,
		reload: AuthoringReload,
	) => {
		if (refreshes(reload)) onCommandsChanged?.();
		const command = savedCommand(kind, name, from.variables);
		const head = savedCommand(kind, name, []);
		if (!command || !head) return;
		const runs = await runsSavedFile(kind, name, path, reload, from.location);
		const now = latest.current;
		const untouched =
			!from.sent &&
			now.draft === from.draft &&
			now.scope === from.scope &&
			now.sentSeq === from.sentSeq;
		if (runs && untouched) {
			onUseCommand(command);
			hint.saved(kind, t("chat.repeatHint.savedInComposer", { command: head }));
		} else if (
			!runs &&
			(reload === "unavailable" || !from.location.sessionId || !runsAsTyped(head))
		)
			hint.saved(kind, t("chat.repeatHint.savedUnavailable", { command: head }));
		else hint.saved(kind, t("chat.repeatHint.savedNextTime", { command: head }));
	};

	if (!hint.view) return null;
	return (
		<>
			<RepeatHint
				view={hint.view}
				className={className}
				onSave={openEditor}
				onNever={hint.never}
				onDismiss={hint.dismiss}
			/>
			<SkillEditorDialog
				open={editing === "skill"}
				onOpenChange={(open) => {
					if (!open) setEditing((current) => (current === "skill" ? null : current));
				}}
				draft={skillDraft}
				targets={targets?.skills ?? null}
				loadError={targetsError}
				{...(workspaceId ? { workspaceId } : {})}
				{...(sessionId ? { sessionId } : {})}
				onSaved={(saved) => {
					if (origin) void finish(origin, "skill", saved.name, saved.path, saved.reload);
				}}
			/>
			<TemplateEditorDialog
				open={editing === "template"}
				onOpenChange={(open) => {
					if (!open) setEditing((current) => (current === "template" ? null : current));
				}}
				workspaceId={workspaceId}
				{...(templateDraft ? { initial: templateDraft } : {})}
				{...(sessionId ? { sessionId } : {})}
				{...(targets ? { targetDirs: targets.templates } : {})}
				onSaved={(saved) => {
					if (origin) void finish(origin, "template", saved.name, saved.path, saved.reload);
				}}
			/>
			<RuleEditorDialog
				open={editing === "rule"}
				onOpenChange={(open) => {
					if (!open) setEditing((current) => (current === "rule" ? null : current));
				}}
				draft={drafts?.rule ?? ""}
				targets={targets?.rules ?? null}
				loadError={targetsError}
				{...(workspaceId ? { workspaceId } : {})}
				{...(sessionId ? { sessionId } : {})}
				onSaved={(saved) => {
					if (refreshes(saved.reload)) onCommandsChanged?.();
					hint.saved("rule", t("chat.repeatHint.ruleAdded", { file: baseName(saved.path) }));
				}}
			/>
		</>
	);
}
