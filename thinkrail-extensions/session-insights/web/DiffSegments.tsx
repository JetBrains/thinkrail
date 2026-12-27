import { cn } from "@thinkrail/extension-sdk/ui/utils";
import type { DiffSegment } from "@thinkrail/pi-session-insights/core";

/** Diff segments keyed by where they start in the joined text: stable without an index key. */
function keyedSegments(diff: readonly DiffSegment[]): (DiffSegment & { key: string })[] {
	const out: (DiffSegment & { key: string })[] = [];
	let offset = 0;
	for (const segment of diff) {
		out.push({ ...segment, key: `${segment.op}:${offset}` });
		offset += segment.text.length;
	}
	return out;
}

export function DiffSegments({ segments }: { segments: readonly DiffSegment[] }) {
	return keyedSegments(segments).map((segment) => (
		<span
			key={segment.key}
			data-op={segment.op}
			className={cn(
				segment.op === "added" && "rounded-sm bg-feedback-success-subtle text-feedback-success",
				segment.op === "removed" &&
					"rounded-sm bg-feedback-error-subtle text-feedback-error line-through",
			)}
		>
			{segment.text}
		</span>
	));
}
