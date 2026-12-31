import type { SubagentResourceSummary } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { elapsedLabel, KindGlyph, resourceState, StateText } from "./resourceRow";

export function SubagentRunLine({
	run,
	now,
}: {
	run: SubagentResourceSummary | undefined;
	now: number;
}) {
	const t = useT();
	const resource = run ? ({ kind: "subagent", summary: run } as const) : undefined;
	const state = resource ? resourceState(resource) : "queued";
	const elapsed = resource ? elapsedLabel(t, resource, now) : null;
	return (
		<span
			data-testid="subagent-run-line"
			data-state={state}
			className="flex min-w-0 items-center gap-4 text-text-muted tr-text-metadata"
		>
			<KindGlyph kind="subagent" state={state} dotRingClassName="ring-bubble-user-bg" />
			<StateText state={state} kind="subagent" />
			{elapsed ? <span className="shrink-0 tabular-nums">{elapsed}</span> : null}
		</span>
	);
}
