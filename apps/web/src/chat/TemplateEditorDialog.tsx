import {
	type AuthoringReload,
	type AuthoringTargets,
	isValidTemplateName,
	type TemplateInfo,
	type TemplateScope,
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
import { assembleTemplate, stripFrontmatter } from "@/prompt";
import { useAppStore } from "@/store";
import { errorText, getTransport, wsErrorCode } from "@/transport";
import { Field, ScopeOption, TargetPath, useOpenings } from "./editorFields";
import { isNativeCommandName } from "./nativeCommands";
import { joinPath } from "./repeatSaves";

export interface TemplateDraft {
	name: string;
	description: string;
	argumentHint: string;
	body: string;
}

export interface SavedTemplate {
	name: string;
	scope: TemplateScope;
	path: string;
	reload: AuthoringReload;
}

export function TemplateEditorDialog({
	open,
	onOpenChange,
	workspaceId,
	template,
	initialScope = "global",
	initialBody = "",
	initial,
	sessionId,
	targetDirs,
	onSaved,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId: string | undefined;
	template?: TemplateInfo | null;
	initialScope?: TemplateScope;
	initialBody?: string;
	/** A prefilled new template (the repeat hint's draft); `initialBody` alone is the history save. */
	initial?: TemplateDraft;
	/** The chat whose resources reload after the save, so the new command expands there. */
	sessionId?: string;
	/** When given, the dialog shows the file the save will write. */
	targetDirs?: AuthoringTargets["templates"];
	onSaved?: (saved: SavedTemplate) => void;
}) {
	const t = useT();
	const [name, setName] = useState("");
	const [scope, setScope] = useState<TemplateScope>("global");
	const [description, setDescription] = useState("");
	const [argumentHint, setArgumentHint] = useState("");
	const [body, setBody] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const openings = useOpenings(open);

	const editing = template != null;
	const targetDir = scope === "project" ? targetDirs?.project : targetDirs?.global;

	const [loading, setLoading] = useState(false);
	useEffect(() => {
		if (!open) return;
		setError(null);
		setSaving(false);
		if (template) {
			setName(template.name);
			setScope(template.scope);
			setDescription(template.description ?? "");
			setArgumentHint(template.argumentHint ?? "");
			setBody("");
			setLoading(true);
			let cancelled = false;
			getTransport()
				.request("template.get", {
					...(workspaceId ? { workspaceId } : {}),
					name: template.name,
					scope: template.scope,
				})
				.then((loaded) => {
					if (cancelled) return;
					setDescription(loaded.description ?? "");
					setArgumentHint(loaded.argumentHint ?? "");
					setBody(stripFrontmatter(loaded.content));
					setLoading(false);
				})
				.catch((err) => {
					if (cancelled) return;
					setError(errorText(err));
				});
			return () => {
				cancelled = true;
			};
		}
		setName(initial?.name ?? "");
		setScope(initialScope);
		setDescription(initial?.description ?? "");
		setArgumentHint(initial?.argumentHint ?? "");
		setBody(initial?.body ?? initialBody);
		setLoading(false);
		return undefined;
	}, [open, template, initialScope, initialBody, initial, workspaceId]);

	const save = async () => {
		if (saving) return;
		const finalName = template ? template.name : name.trim();
		if (!isValidTemplateName(finalName)) {
			setError(t("chat.templateEditor.invalidName"));
			return;
		}
		if (initial && (/\s/.test(finalName) || isNativeCommandName(finalName))) {
			setError(t("chat.templateEditor.nameNotCommand"));
			return;
		}
		if (
			scope === "project" &&
			(!workspaceId || (targetDirs !== undefined && !targetDirs.project))
		) {
			setError(t("chat.templateEditor.projectNeedsWorkspace"));
			return;
		}
		setSaving(true);
		setError(null);
		const opening = openings.current;
		const current = () => opening === openings.current;
		const persist = async () => {
			const saved = await getTransport().request("template.save", {
				...(workspaceId ? { workspaceId } : {}),
				...(sessionId ? { sessionId } : {}),
				scope,
				name: finalName,
				content: assembleTemplate(description, argumentHint, body),
				...(template ? {} : { create: true }),
			});
			useAppStore.getState().bumpTemplatesVersion();
			if (current()) onOpenChange(false);
			onSaved?.({ name: finalName, scope, path: saved.filePath, reload: saved.reload ?? "none" });
		};
		await persist()
			.catch((err: unknown) => {
				if (!current()) return;
				setError(
					wsErrorCode(err) === "TEMPLATE_EXISTS"
						? t("chat.templateEditor.nameTaken", { name: finalName })
						: errorText(err),
				);
			})
			.finally(() => {
				if (current()) setSaving(false);
			});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent size="lg" data-testid="template-editor-dialog" className="gap-12">
				<DialogHeader>
					<DialogTitle>
						{editing
							? t("chat.templateEditor.editTitle", { name: template.name })
							: t("chat.templateEditor.newTitle")}
					</DialogTitle>
				</DialogHeader>

				<div className="relative flex max-h-[60vh] flex-col gap-12 overflow-y-auto">
					<Field id="template-name" label={t("chat.templateEditor.name")}>
						<input
							id="template-name"
							data-testid="template-name-input"
							value={name}
							disabled={editing}
							onChange={(e) => setName(e.target.value)}
							placeholder={t("chat.templateEditor.namePlaceholder")}
							spellCheck={false}
							className={inputClass("l", "w-full")}
						/>
					</Field>

					<div className="flex flex-col gap-4">
						<span className="tr-title-compact text-text-default">
							{t("chat.templateEditor.scope")}
						</span>
						<div className="flex gap-8">
							<ScopeOption
								id="global"
								label={t("chat.templateEditor.scopeGlobal")}
								active={scope === "global"}
								disabled={editing}
								onSelect={() => setScope("global")}
							/>
							<ScopeOption
								id="project"
								label={t("chat.templateEditor.scopeProject")}
								active={scope === "project"}
								disabled={
									editing || !workspaceId || (targetDirs !== undefined && !targetDirs.project)
								}
								onSelect={() => setScope("project")}
							/>
						</div>
						{!workspaceId && !editing ? (
							<p className="text-text-muted tr-text-metadata">
								{t("chat.templateEditor.projectScopeHint")}
							</p>
						) : null}
						{targetDir && !editing ? (
							<TargetPath
								label={t("chat.repeatHint.writesTo")}
								path={joinPath(targetDir, `${name.trim() || "…"}.md`)}
								testId="template-target-path"
							/>
						) : null}
					</div>

					<Field id="template-description" label={t("chat.templateEditor.description")}>
						<input
							id="template-description"
							data-testid="template-description-input"
							disabled={loading}
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder={t("chat.templateEditor.descriptionPlaceholder")}
							spellCheck={false}
							className={inputClass("l", "w-full")}
						/>
					</Field>

					<Field id="template-argument-hint" label={t("chat.templateEditor.argumentHint")}>
						<input
							id="template-argument-hint"
							data-testid="template-argument-hint-input"
							disabled={loading}
							value={argumentHint}
							onChange={(e) => setArgumentHint(e.target.value)}
							placeholder={t("chat.templateEditor.argumentHintPlaceholder")}
							spellCheck={false}
							className={inputClass("l", "w-full")}
						/>
					</Field>

					<Field id="template-body" label={t("chat.templateEditor.body")}>
						<Textarea
							id="template-body"
							data-testid="template-body-input"
							disabled={loading}
							value={body}
							onChange={(e) => setBody(e.target.value)}
							placeholder={t("chat.templateEditor.bodyPlaceholder")}
							spellCheck={false}
							rows={8}
						/>
						<p className="text-text-muted tr-text-metadata">
							{t("chat.templateEditor.syntaxHint")}
						</p>
					</Field>
				</div>

				{error ? (
					<p
						data-testid="template-error"
						className="max-h-[20vh] shrink-0 overflow-y-auto text-feedback-error tr-text-metadata"
					>
						{error}
					</p>
				) : null}

				<DialogFooter>
					<Button
						data-testid="template-cancel"
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						{t("common.cancel")}
					</Button>
					<Button
						data-testid="template-save"
						disabled={saving || loading || (!editing && !name.trim())}
						onClick={() => void save()}
					>
						{t("common.save")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
