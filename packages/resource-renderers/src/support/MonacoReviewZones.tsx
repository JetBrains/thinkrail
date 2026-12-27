import { useT } from "@thinkrail/locales/react";
import { useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { draftLineLabel, type SurfaceReview, threadLineRange } from "../registry";
import { ReviewComposer } from "./ReviewComposer";
import { ReviewThreadCard } from "./ReviewThreadCard";
import type { MonacoReviewZoneState } from "./reviewWidgets";
import { linesLabel } from "./sourceLines";

export function MonacoReviewZones({
	zones,
	review,
	onCloseComposer,
	onReturnFocus,
	onRendered,
}: {
	zones: MonacoReviewZoneState;
	review: SurfaceReview | undefined;
	onCloseComposer: () => void;
	onReturnFocus: (line?: number) => void;
	onRendered: () => void;
}) {
	const t = useT();
	useLayoutEffect(onRendered, [onRendered, review, zones]);
	if (!review) return null;
	const threads = new Map(review.threads.map((thread) => [thread.id, thread]));
	const composer = zones.composer;
	return (
		<>
			{zones.threads.map((zone) => {
				const thread = threads.get(zone.commentId);
				return thread
					? createPortal(
							<ReviewThreadCard
								thread={thread}
								actions={review.actions}
								onReturnFocus={() => onReturnFocus(threadLineRange(thread)?.endLine)}
							/>,
							zone.node,
							`thread:${zone.commentId}`,
						)
					: null;
			})}
			{composer
				? createPortal(
						<ReviewComposer
							draft={{
								selectors: [{ kind: "lineRange", ...composer.selection }],
								label: draftLineLabel(composer.selection.startLine, composer.selection.endLine),
							}}
							label={linesLabel(t, composer.selection)}
							commenting={review.commenting}
							onClose={onCloseComposer}
							onReturnFocus={() => onReturnFocus()}
						/>,
						composer.node,
						"composer",
					)
				: null}
		</>
	);
}
