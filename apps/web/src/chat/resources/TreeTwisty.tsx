import { RiArrowDownSLine, RiArrowRightSLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import type { TreeRow } from "./delegationTree";

const LINE = "before:absolute before:left-1/2 before:border-border-default before:border-l";
const ARM =
	"after:absolute after:top-1/2 after:left-1/2 after:w-6 after:border-border-default after:border-t";

const GUIDE = {
	blank: "",
	line: cn(LINE, "before:inset-y-0"),
	tee: cn(LINE, ARM, "before:inset-y-0"),
	elbow: cn(LINE, ARM, "before:top-0 before:h-1/2"),
} as const;

function Guide({ kind }: { kind: keyof typeof GUIDE }) {
	return (
		<span aria-hidden data-guide={kind} className={cn("relative w-14 shrink-0", GUIDE[kind])} />
	);
}

export function TreeTwisty({
	row,
	name,
	onToggle,
}: {
	row: TreeRow | null;
	name: string;
	onToggle: () => void;
}) {
	const t = useT();
	const level = row?.node.level ?? 1;
	const Chevron = row?.expanded ? RiArrowDownSLine : RiArrowRightSLine;
	return (
		<span className="col-start-1 row-start-1 flex self-stretch">
			{row?.guides.map((guide) => (
				<Guide key={guide.depth} kind={guide.continues ? "line" : "blank"} />
			))}
			{level > 1 ? <Guide kind={row?.last ? "elbow" : "tee"} /> : null}
			{row?.expanded !== undefined ? (
				<button
					type="button"
					tabIndex={-1}
					data-testid="resource-twisty"
					aria-label={
						row.expanded
							? t("resources.tree.collapse", { name })
							: t("resources.tree.expand", { name })
					}
					onMouseDown={(event) => event.preventDefault()}
					onClick={(event) => {
						event.stopPropagation();
						onToggle();
					}}
					className="flex w-14 shrink-0 items-center justify-center self-center rounded-xs text-text-subtle hover:text-text-default focus-visible:focus-ring"
				>
					<Chevron aria-hidden className="size-14" />
				</button>
			) : null}
		</span>
	);
}
