import type {
	AuthoringReload,
	AuthoringTargets,
	RepeatPick,
	TemplateInfo,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useEffect, useMemo, useState } from "react";
import { getTransport } from "@/transport";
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
	const [templates, setTemplates] = useState<readonly TemplateInfo[]>([]);
	const { workspaceId, sessionId } = location;

	useEffect(() => {
		if (editing === null) return;
		let cancelled = false;
		setTargets(null);
		getTransport()
			.request("authoring.targets", workspaceId ? { workspaceId } : {})
			.then((next) => {
				if (!cancelled) setTargets(next);
			})
			.catch(() => {});
		if (editing === "template")
			getTransport()
				.request("template.list", workspaceId ? { workspaceId } : {})
				.then((next) => {
					if (!cancelled) setTemplates(next.templates);
				})
				.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [editing, workspaceId]);

	const match = hint.match;
	const drafts = match?.drafts;
	const skillDraft = useMemo(
		() =>
			drafts
				? { name: drafts.name, description: drafts.description, body: drafts.skillBody }
				: { name: "", description: "", body: "" },
		[drafts],
	);
	const templateDraft = useMemo(
		() =>
			drafts
				? {
						name: drafts.name,
						description: drafts.description,
						argumentHint: drafts.argumentHint,
						body: drafts.templateBody,
					}
				: undefined,
		[drafts],
	);

	const usable = (reload: AuthoringReload) => (sessionId ? reload === "reloaded" : true);

	const refreshes = (reload: AuthoringReload) => reload === "reloaded" || !sessionId;

	const finish = (kind: RepeatPick, name: string, reload: AuthoringReload) => {
		if (refreshes(reload)) onCommandsChanged?.();
		const command = savedCommand(kind, name, match?.variables ?? []);
		const head = savedCommand(kind, name, []);
		if (command && head && !hint.sent && usable(reload)) {
			onUseCommand(command);
			hint.saved(kind, t("chat.repeatHint.savedInComposer", { command: head }));
		} else if (head) hint.saved(kind, t("chat.repeatHint.savedNextTime", { command: head }));
	};

	if (!hint.view) return null;
	return (
		<>
			<RepeatHint
				view={hint.view}
				className={className}
				onSave={setEditing}
				onNever={hint.never}
				onDismiss={hint.dismiss}
			/>
			<SkillEditorDialog
				open={editing === "skill"}
				onOpenChange={(open) => !open && setEditing(null)}
				draft={skillDraft}
				targets={targets?.skills ?? null}
				{...(workspaceId ? { workspaceId } : {})}
				{...(sessionId ? { sessionId } : {})}
				onSaved={(saved) => finish("skill", saved.name, saved.reload)}
			/>
			<TemplateEditorDialog
				open={editing === "template"}
				onOpenChange={(open) => !open && setEditing(null)}
				workspaceId={workspaceId}
				{...(templateDraft ? { initial: templateDraft } : {})}
				{...(sessionId ? { sessionId } : {})}
				{...(targets ? { targetDirs: targets.templates } : {})}
				existing={templates}
				onSaved={(saved) => finish("template", saved.name, saved.reload)}
			/>
			<RuleEditorDialog
				open={editing === "rule"}
				onOpenChange={(open) => !open && setEditing(null)}
				draft={drafts?.rule ?? ""}
				targets={targets?.rules ?? null}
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
