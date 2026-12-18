import {
	type IssueReference,
	type PullRequestListProblem,
	REFERENCES_PROTOCOL_VERSION,
	type ReferencePage,
} from "@thinkrail/contracts";
import { useEffect, useState } from "react";
import { useAppStore } from "../store";
import { getTransport } from "../transport";

const SEARCH_DELAY_MS = 150;

export type ReferenceProblem = Exclude<PullRequestListProblem, "not-github">;

export interface ReferenceSearch {
	references: IssueReference[];
	problem: ReferenceProblem | null;
	retry: () => void;
}

export function referencesToShow(
	page: ReferencePage,
): Pick<ReferenceSearch, "references" | "problem"> | null {
	if (page.unavailable === "not-github") return null;
	if (page.unavailable) return { references: [], problem: page.unavailable };
	return page.references.length > 0 ? { references: page.references, problem: null } : null;
}

export function useReferenceSearch(
	projectId: string | null,
	query: string | null,
): ReferenceSearch | null {
	const supported = useAppStore(
		(s) => s.protocolVersion !== null && s.protocolVersion >= REFERENCES_PROTOCOL_VERSION,
	);
	const enabled = supported && projectId !== null && query !== null;
	const [answer, setAnswer] = useState<{ projectId: string; page: ReferencePage } | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		if (!enabled || projectId === null || query === null) {
			setAnswer(null);
			return;
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			void getTransport()
				.request("pr.references", { projectId, ...(query ? { query } : {}) })
				.then(
					(page) => {
						if (!cancelled) setAnswer({ projectId, page });
					},
					() => {},
				);
		}, SEARCH_DELAY_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [enabled, projectId, query, attempt]);

	if (!enabled || answer === null || answer.projectId !== projectId) return null;
	const shown = referencesToShow(answer.page);
	return shown ? { ...shown, retry: () => setAttempt((n) => n + 1) } : null;
}
