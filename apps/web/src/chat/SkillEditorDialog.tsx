import {
	type AuthoringReload,
	type AuthoringScope,
	type AuthoringTargets,
	isValidSkillName,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@thinkrail/ui/dialog";
import { inputClass } from "@thinkrail/ui/input";
import { Textarea } from "@thinkrail/ui/textarea";
import { useEffect, useState } from "react";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { Field, ScopeOption, TargetPath, useOpenings } from "./editorFields";
import { assembleSkill, joinPath } from "./repeatSaves";

export interface SkillDraft {
	name: string;
	description: string;
	body: string;
}

export interface SavedSkill {
	name: string;
	path: string;
	reload: AuthoringReload;
}

export function SkillEditorDialog({
	open,
	onOpenChange,
	draft,
	targets,
	workspaceId,
	sessionId,
	loadError = null,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	draft: SkillDraft;
	targets: AuthoringTargets["skills"] | null;
	workspaceId?: string;
	sessionId?: string;
	/** Why the targets could not be read; Save stays disabled meanwhile. */
	loadError?: string | null;
	onSaved: (saved: SavedSkill) => void;
}) {
	const t = useT();
	const [name, setName] = useState("");
	const [scope, setScope] = useState<AuthoringScope>("personal");
	const [description, setDescription] = useState("");
	const [body, setBody] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const openings = useOpenings(open);

	useEffect(() => {
		if (!open) return;
		setName(draft.name);
		setScope("personal");
		setDescription(draft.description);
		setBody(draft.body);
		setError(null);
		setSaving(false);
	}, [open, draft]);

	const root = scope === "project" ? targets?.project : targets?.personal;
	const trimmedName = name.trim();

	const save = async () => {
		if (saving) return;
		if (!isValidSkillName(trimmedName)) {
			setError(t("chat.skillEditor.invalidName"));
			return;
		}
		if (!description.trim()) {
			setError(t("chat.skillEditor.needsDescription"));
			return;
		}
		setSaving(true);
		setError(null);
		const opening = openings.current;
		const current = () => opening === openings.current;
		await getTransport()
			.request("skill.create", {
				...(workspaceId ? { workspaceId } : {}),
				...(sessionId ? { sessionId } : {}),
				scope,
				name: trimmedName,
				content: assembleSkill(trimmedName, description, body),
			})
			.then((saved) => {
				if (current()) onOpenChange(false);
				onSaved({ name: trimmedName, ...saved });
			})
			.catch((err: unknown) => {
				if (!current()) return;
				setError(
					wsErrorCode(err) === "SKILL_EXISTS"
						? t("chat.skillEditor.nameTaken", { name: trimmedName })
						: errorText(err),
				);
			})
			.finally(() => {
				if (current()) setSaving(false);
			});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent data-testid="skill-editor-dialog" className="max-w-[36rem] gap-12">
				<DialogHeader>
					<DialogTitle>{t("chat.skillEditor.title")}</DialogTitle>
				</DialogHeader>
				<div className="relative flex max-h-[60vh] flex-col gap-12 overflow-y-auto">
					<Field id="skill-name" label={t("chat.skillEditor.name")}>
						<input
							id="skill-name"
							data-testid="skill-name-input"
							value={name}
							onChange={(e) => setName(e.target.value)}
							spellCheck={false}
							className={inputClass("l", "w-full")}
						/>
						<p className="text-text-muted tr-text-metadata">{t("chat.skillEditor.nameHint")}</p>
					</Field>
					<div className="flex flex-col gap-4">
						<span className="tr-title-compact text-text-default">
							{t("chat.skillEditor.scope")}
						</span>
						<div className="flex gap-8">
							<ScopeOption
								id="personal"
								testIdPrefix="skill-scope"
								label={t("chat.skillEditor.scopePersonal")}
								active={scope === "personal"}
								disabled={false}
								onSelect={() => setScope("personal")}
							/>
							<ScopeOption
								id="project"
								testIdPrefix="skill-scope"
								label={t("chat.skillEditor.scopeProject")}
								active={scope === "project"}
								disabled={!targets?.project}
								onSelect={() => setScope("project")}
							/>
						</div>
						{root ? (
							<TargetPath
								label={t("chat.repeatHint.writesTo")}
								path={joinPath(root, trimmedName || "…", "SKILL.md")}
								testId="skill-target-path"
							/>
						) : null}
					</div>
					<Field id="skill-description" label={t("chat.skillEditor.description")}>
						<input
							id="skill-description"
							data-testid="skill-description-input"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							className={inputClass("l", "w-full")}
						/>
						<p className="text-text-muted tr-text-metadata">
							{t("chat.skillEditor.descriptionHint")}
						</p>
					</Field>
					<Field id="skill-body" label={t("chat.skillEditor.body")}>
						<Textarea
							id="skill-body"
							data-testid="skill-body-input"
							value={body}
							onChange={(e) => setBody(e.target.value)}
							rows={8}
						/>
					</Field>
					{(error ?? loadError) ? (
						<p data-testid="skill-error" className="text-feedback-error tr-text-metadata">
							{error ?? loadError}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button data-testid="skill-cancel" variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						data-testid="skill-save"
						disabled={saving || !trimmedName || !targets}
						onClick={() => void save()}
					>
						{t("chat.skillEditor.save")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
