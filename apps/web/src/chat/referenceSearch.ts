import {
	type IssueReference,
	type PullRequestListProblem,
	REFERENCES_PROTOCOL_VERSION,
	type ReferencePage,
	referenceMatches,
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

function stillNamed(reference: IssueReference, query: string): boolean {
	const typed = query.trim();
	return /^\d+$/.test(typed)
		? reference.number === Number(typed)
		: referenceMatches(reference, typed);
}

export function referencesToShow(
	page: ReferencePage,
	answered: string,
	query: string,
): Pick<ReferenceSearch, "references" | "problem"> | null {
	if (page.unavailable === "not-github") return null;
	if (page.unavailable) return { references: [], problem: page.unavailable };
	const references =
		answered === query ? page.references : page.references.filter((row) => stillNamed(row, query));
	return references.length > 0 ? { references, problem: null } : null;
}

export function useReferenceSearch(
	projectId: string | null,
	query: string | null,
): ReferenceSearch | null {
	const supported = useAppStore(
		(s) => s.protocolVersion !== null && s.protocolVersion >= REFERENCES_PROTOCOL_VERSION,
	);
	const enabled = supported && projectId !== null && query !== null;
	const [answer, setAnswer] = useState<{
		projectId: string;
		query: string;
		page: ReferencePage;
	} | null>(null);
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
						if (!cancelled) setAnswer({ projectId, query, page });
					},
					() => {
						if (!cancelled) {
							setAnswer({ projectId, query, page: { references: [], unavailable: "failed" } });
						}
					},
				);
		}, SEARCH_DELAY_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [enabled, projectId, query, attempt]);

	if (!enabled || query === null || answer === null || answer.projectId !== projectId) return null;
	const shown = referencesToShow(answer.page, answer.query, query);
	return shown ? { ...shown, retry: () => setAttempt((n) => n + 1) } : null;
}
