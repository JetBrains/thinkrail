import { RiArrowRightSLine as ChevronRight } from "@remixicon/react";
import { cn } from "@thinkrail/ui/utils";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useDetailFold, useFold } from "./foldState";
import { packageFileLabels, type ReviewPackageItem } from "./reviewPackage";

function keyPackageItems(items: ReviewPackageItem[]): { key: string; item: ReviewPackageItem }[] {
	const seen = new Map<string, number>();
	return items.map((item) => {
		const base = `${item.lineRef}·${item.body}`;
		const n = (seen.get(base) ?? 0) + 1;
		seen.set(base, n);
		return { key: `${base}·${n}`, item };
	});
}

type PackageCommentRowProps = {
	foldId: string;
	item: ReviewPackageItem;
	fileLabel: string | undefined;
};

function PackageCommentRow({ foldId, item, fileLabel }: PackageCommentRowProps) {
	const [expanded, toggle, toggleRef] = useFold(foldId);
	return (
		<PackageCommentRowView
			item={item}
			fileLabel={fileLabel}
			expanded={expanded}
			toggle={toggle}
			toggleRef={toggleRef}
		/>
	);
}

function DetailPackageCommentRow({ foldId, item, fileLabel }: PackageCommentRowProps) {
	const [expanded, toggle, toggleRef] = useDetailFold(foldId);
	return (
		<PackageCommentRowView
			item={item}
			fileLabel={fileLabel}
			expanded={expanded}
			toggle={toggle}
			toggleRef={toggleRef}
		/>
	);
}

function PackageCommentRowView({
	item,
	fileLabel,
	expanded,
	toggle,
	toggleRef,
}: Omit<PackageCommentRowProps, "foldId"> & {
	expanded: boolean;
	toggle: (event?: ReactMouseEvent<HTMLElement>) => void;
	toggleRef: (element: HTMLElement | null) => void;
}) {
	const detail = item.fragment ?? item.locator;
	return (
		<li data-testid="review-package-item" data-chat-fold-root data-expanded={expanded}>
			<button
				ref={toggleRef}
				type="button"
				data-testid="review-package-item-toggle"
				aria-expanded={expanded}
				onClick={toggle}
				className="flex w-full cursor-pointer select-none items-start gap-4 rounded-sm px-4 py-4 text-left transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				<ChevronRight
					className={cn(
						"mt-2 size-16 shrink-0 text-text-subtle transition-transform",
						expanded && "rotate-90",
					)}
				/>
				{fileLabel ? (
					<span
						data-testid="review-package-item-file"
						title={item.path ?? undefined}
						className="shrink-0 tr-code-text text-text-muted"
					>
						{fileLabel}
					</span>
				) : null}
				{item.lineRef && (
					<span className="shrink-0 tr-code-text text-text-subtle">{item.lineRef}</span>
				)}
				<span
					className={cn(
						"min-w-0 flex-1 text-text-default",
						expanded ? "whitespace-pre-wrap" : "truncate",
					)}
				>
					{item.body}
				</span>
			</button>
			{expanded && detail && (
				<pre className="mb-4 ml-16 max-h-128 overflow-auto whitespace-pre-wrap rounded-sm border border-border-muted bg-sunken px-8 py-4 tr-code-text text-text-muted">
					{detail}
				</pre>
			)}
		</li>
	);
}

export function ReviewPackageComments({
	foldPrefix,
	items,
	detailFolds = false,
}: {
	foldPrefix: string;
	items: ReviewPackageItem[];
	/** Seed the rows from the step-details default (the agent's request_review findings). */
	detailFolds?: boolean;
}): ReactNode {
	if (items.length === 0) return null;
	const fileLabels = packageFileLabels(items);
	const Row = detailFolds ? DetailPackageCommentRow : PackageCommentRow;
	return (
		<ul className="mt-4 flex flex-col">
			{keyPackageItems(items).map(({ key, item }) => (
				<Row
					key={key}
					foldId={`${foldPrefix}:${key}`}
					item={item}
					fileLabel={item.path === null ? undefined : fileLabels.get(item.path)}
				/>
			))}
		</ul>
	);
}
