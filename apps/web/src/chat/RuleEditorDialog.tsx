import type {
	AuthoringReload,
	AuthoringScope,
	AuthoringTargets,
	RuleTarget,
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
import { Textarea } from "@thinkrail/ui/textarea";
import { useEffect, useState } from "react";
import { errorText, getTransport } from "@/transport";
import { Field, ScopeOption, TargetPath, useOpenings } from "./editorFields";

export interface SavedRule {
	path: string;
	reload: AuthoringReload;
}

export function ruleLine(text: string): string {
	return `- ${text.replace(/\s+/g, " ").trim()}`;
}

export function RuleEditorDialog({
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
	draft: string;
	targets: AuthoringTargets["rules"] | null;
	workspaceId?: string;
	sessionId?: string;
	/** Why the targets could not be read; Save stays disabled meanwhile. */
	loadError?: string | null;
	onSaved: (saved: SavedRule) => void;
}) {
	const t = useT();
	const [scope, setScope] = useState<AuthoringScope>("personal");
	const [text, setText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const openings = useOpenings(open);
	const [scopeChosen, setScopeChosen] = useState(false);
	const hasProject = targets?.project !== undefined;

	useEffect(() => {
		if (!open) return;
		setText(draft);
		setScopeChosen(false);
		setError(null);
		setSaving(false);
	}, [open, draft]);

	useEffect(() => {
		if (open && !scopeChosen) setScope(hasProject ? "project" : "personal");
	}, [open, scopeChosen, hasProject]);

	const chooseScope = (next: AuthoringScope) => {
		setScopeChosen(true);
		setScope(next);
	};

	const target: RuleTarget | undefined = scope === "project" ? targets?.project : targets?.personal;

	const save = async () => {
		if (saving || !text.trim()) return;
		setSaving(true);
		setError(null);
		const opening = openings.current;
		const current = () => opening === openings.current;
		await getTransport()
			.request("rule.append", {
				...(workspaceId ? { workspaceId } : {}),
				...(sessionId ? { sessionId } : {}),
				scope,
				text,
			})
			.then((saved) => {
				if (current()) onOpenChange(false);
				onSaved(saved);
			})
			.catch((err: unknown) => {
				if (current()) setError(errorText(err));
			})
			.finally(() => {
				if (current()) setSaving(false);
			});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent data-testid="rule-editor-dialog" className="max-w-[36rem] gap-12">
				<DialogHeader>
					<DialogTitle>{t("chat.ruleEditor.title")}</DialogTitle>
				</DialogHeader>
				<div className="relative flex max-h-[60vh] flex-col gap-12 overflow-y-auto">
					<div className="flex flex-col gap-4">
						<span className="tr-title-compact text-text-default">{t("chat.ruleEditor.file")}</span>
						<div className="flex gap-8">
							<ScopeOption
								id="project"
								testIdPrefix="rule-scope"
								label={t("chat.ruleEditor.scopeProject")}
								active={scope === "project"}
								disabled={!hasProject}
								onSelect={() => chooseScope("project")}
							/>
							<ScopeOption
								id="personal"
								testIdPrefix="rule-scope"
								label={t("chat.ruleEditor.scopePersonal")}
								active={scope === "personal"}
								disabled={false}
								onSelect={() => chooseScope("personal")}
							/>
						</div>
					</div>
					<Field id="rule-text" label={t("chat.ruleEditor.rule")}>
						<Textarea
							id="rule-text"
							data-testid="rule-text-input"
							value={text}
							onChange={(e) => setText(e.target.value)}
							rows={3}
						/>
					</Field>
					{target ? (
						<div className="flex flex-col gap-4">
							<TargetPath
								label={t(target.exists ? "chat.ruleEditor.appendsTo" : "chat.ruleEditor.creates")}
								path={target.path}
								testId="rule-target-path"
							/>
							<pre
								data-testid="rule-preview"
								className="overflow-x-auto whitespace-pre-wrap break-words rounded-sm border border-border-default bg-control-bg px-8 py-6 tr-code-text-small"
							>
								{target.tail.map((line, index) => (
									<span key={`${index}:${line}`} className="block text-text-muted">
										{`  ${line}`}
									</span>
								))}
								{target.exists ? <span className="block text-feedback-success">+</span> : null}
								<span className="block text-feedback-success">{`+ ${ruleLine(text)}`}</span>
							</pre>
						</div>
					) : null}
					{(error ?? loadError) ? (
						<p data-testid="rule-error" className="text-feedback-error tr-text-metadata">
							{error ?? loadError}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button data-testid="rule-cancel" variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						data-testid="rule-save"
						disabled={saving || !text.trim() || !targets}
						onClick={() => void save()}
					>
						{t("chat.ruleEditor.save")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
