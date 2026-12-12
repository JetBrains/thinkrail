import type { GitFileChange } from "@thinkrail/contracts";
import { DiffStatBadge } from "@thinkrail/ui/diff-stat-badge";
import { statusLetter } from "../chat/planView";
import { statusNameClass } from "./changesModel";

function FileStatusLetter({ status }: { status: GitFileChange["status"] }) {
	return (
		<span className={`w-16 shrink-0 text-center tr-text-metadata ${statusNameClass(status)}`}>
			{statusLetter(status)}
		</span>
	);
}

export function FileRow({ file, onOpen }: { file: GitFileChange; onOpen: () => void }) {
	return (
		<li>
			<button
				type="button"
				data-testid="plan-file-row"
				onClick={onOpen}
				title={file.path}
				className="flex min-h-panel-row w-full min-w-0 items-center gap-8 rounded-sm px-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				<FileStatusLetter status={file.status} />
				<span
					className={`min-w-0 flex-1 truncate tr-text-ui text-text-muted ${statusNameClass(file.status)}`}
				>
					{file.path}
				</span>
				<DiffStatBadge added={file.added ?? 0} removed={file.removed ?? 0} />
			</button>
		</li>
	);
}
