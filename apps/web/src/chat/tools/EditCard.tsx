import { RiPencilLine as Pencil } from "@remixicon/react";
import { resultText, strArg, type ToolRenderProps } from "@thinkrail/extension-api/web";
import { useT } from "@thinkrail/locales/react";
import { editFilePath } from "../fileTargets";
import { Collapsible } from "./Collapsible";
import { ToolFileLink } from "./ToolFileLink";

export function EditCard({
	toolCallId,
	args,
	result,
	status,
	workspaceRoot,
	onOpenFile,
}: ToolRenderProps) {
	const path = editFilePath(args, result, status);
	const changes = editChanges(args);
	const message = resultText(result);

	if (status === "error") {
		return (
			<div data-testid="tool-edit" className="flex flex-col gap-4">
				<EditHeader
					path={path}
					workspaceRoot={workspaceRoot}
					onOpenFile={onOpenFile}
					disabled={true}
				/>
				<pre className="overflow-auto px-8 py-4 text-feedback-error tr-code-text">{message}</pre>
			</div>
		);
	}

	const lines = changes.flatMap(({ oldText, newText }) => [
		...(oldText ? oldText.split("\n") : []).map((text) => ({ text, added: false })),
		...(newText ? newText.split("\n") : []).map((text) => ({ text, added: true })),
	]);

	return (
		<div data-testid="tool-edit" className="flex flex-col gap-4">
			<EditHeader
				path={path}
				workspaceRoot={workspaceRoot}
				onOpenFile={onOpenFile}
				disabled={status !== "done"}
			/>
			<Collapsible
				id={`${toolCallId}:content`}
				lines={lines.length}
				fadeClass="bg-[linear-gradient(to_top,var(--container-elevated-bg),transparent)]"
			>
				<div className="overflow-auto rounded-sm border border-border-default tr-code-text">
					{lines.map((line, i) => {
						const key = `line-${i}`;
						return line.added ? (
							<div key={key} className="flex bg-feedback-success-subtle">
								<span className="w-24 shrink-0 select-none px-4 text-right text-feedback-success-muted">
									+
								</span>
								<pre className="min-w-0 flex-1 px-4 text-feedback-success tr-code-text">
									{line.text}
								</pre>
							</div>
						) : (
							<div key={key} className="flex bg-feedback-error-subtle">
								<span className="w-24 shrink-0 select-none px-4 text-right text-feedback-error-muted">
									−
								</span>
								<pre className="min-w-0 flex-1 px-4 text-feedback-error tr-code-text">
									{line.text}
								</pre>
							</div>
						);
					})}
				</div>
			</Collapsible>
		</div>
	);
}

interface EditChange {
	oldText: string;
	newText: string;
}

/** `pi` sends `edits` as a list, a JSON string of one, or a single object; old chats used top-level texts. */
function editChanges(args: Record<string, unknown>): EditChange[] {
	let edits = args.edits;
	if (typeof edits === "string") {
		try {
			edits = JSON.parse(edits);
		} catch {
			edits = undefined;
		}
	}
	if (edits && typeof edits === "object") {
		return (Array.isArray(edits) ? edits : [edits])
			.filter((edit): edit is Record<string, unknown> => !!edit && typeof edit === "object")
			.map(change);
	}
	return [change(args)];
}

function change(args: Record<string, unknown>): EditChange {
	return {
		oldText: strArg(args, "oldText") || strArg(args, "old_string") || strArg(args, "old"),
		newText: strArg(args, "newText") || strArg(args, "new_string") || strArg(args, "new"),
	};
}

function EditHeader({
	path,
	workspaceRoot,
	onOpenFile,
	disabled,
}: {
	path: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
	disabled: boolean;
}) {
	const t = useT();
	return (
		<div className="flex items-center gap-4 tr-text-metadata">
			<Pencil className="size-12 shrink-0 text-feedback-warning" />
			<ToolFileLink
				path={path}
				workspaceRoot={workspaceRoot}
				onOpenFile={onOpenFile}
				disabled={disabled}
				className="text-text-default"
			/>
			<span className="shrink-0 text-text-muted">{t("tools.edit.edited")}</span>
		</div>
	);
}
