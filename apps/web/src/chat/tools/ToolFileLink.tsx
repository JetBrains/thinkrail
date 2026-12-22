import { cn } from "@thinkrail/ui/utils";
import { isAbsolutePath, projectRelativePath } from "@/lib";
import { hasUriScheme, workspaceFileTarget } from "../fileTargets";

export function ToolFileLink({
	path,
	workspaceRoot,
	onOpenFile,
	disabled = false,
	className,
	label,
}: {
	path: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
	disabled?: boolean;
	className?: string;
	label?: string;
}) {
	const displayPath =
		label ??
		(path.trim() && !isAbsolutePath(path) && hasUriScheme(path)
			? path
			: projectRelativePath(path, workspaceRoot));
	const target = disabled ? null : workspaceFileTarget(path, workspaceRoot);
	if (!target || !onOpenFile) {
		return (
			<span
				data-testid="tool-file-reference"
				className={cn("min-w-0 truncate", className)}
				title={path}
			>
				{displayPath}
			</span>
		);
	}
	return (
		<button
			type="button"
			data-testid="tool-file-link"
			data-path={target}
			title={path}
			onClick={() => onOpenFile(target)}
			className={cn(
				"min-w-0 cursor-pointer truncate rounded-xs text-left hover:underline focus-visible:focus-ring",
				className,
			)}
		>
			{displayPath}
		</button>
	);
}
