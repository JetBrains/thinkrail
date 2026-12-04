import type { OverviewLink } from "../overview/OverviewView";
import type { TraceIntent } from "../trace/TraceExplorer";
import type { Section, SessionViewState, TraceMode } from "./viewState";

/** The data a section asks for the first time it shows, kept across switches. */
export type Need = "timeline" | "subagents" | "cost" | "files";

export interface Navigation {
	section: Section;
	mode: TraceMode;
	selectedId: string | null;
	intent: TraceIntent | null;
	/** Bumped by a jump, so the trace remounts and reveals the event. */
	jump: number;
	/**
	 * The section opens at a jump's target rather than where it was left: the trace scrolled to the
	 * selection, *Cost & context* to its context half. Any move clears it, and *Cost & context* once shown.
	 */
	reveal: boolean;
	seen: ReadonlySet<Need>;
}

function needOf(section: Section, mode: TraceMode): Need | null {
	if (section === "trace") return mode === "tree" ? null : "timeline";
	if (section === "subagents" || section === "cost" || section === "files") return section;
	return null;
}

/** `navigation` moved to another place, the data that place needs marked as wanted. */
export function moved(navigation: Navigation, to: Partial<Omit<Navigation, "seen">>): Navigation {
	const next = { ...navigation, reveal: false, ...to };
	const need = needOf(next.section, next.mode);
	return need === null || navigation.seen.has(need)
		? next
		: { ...next, seen: new Set(navigation.seen).add(need) };
}

/** A jump asked of a session view from outside it: a section, an event (in the trace unless a section is named), or both. */
export interface SessionJump {
	section?: Section;
	eventId?: string;
}

/** A jump handed to a mounted view; a new `seq` is a new request. */
export interface SessionRequest extends SessionJump {
	seq: number;
}

/** `navigation` after a jump: an event opens the trace's tree there (revealed), or selects it in the named section. */
export function requested(navigation: Navigation, jump: SessionJump): Navigation {
	const { section, eventId } = jump;
	if (eventId === undefined)
		return section === undefined ? navigation : moved(navigation, { section });
	if (section === undefined || section === "trace")
		return moved(navigation, {
			section: "trace",
			mode: "tree",
			selectedId: eventId,
			intent: null,
			jump: navigation.jump + 1,
			reveal: true,
		});
	return moved(navigation, { section, selectedId: eventId });
}

/** The saved view a jump leaves: the section and selection `requested` moves to. */
export function requestedView(view: SessionViewState, jump: SessionJump): SessionViewState {
	const { section, eventId } = jump;
	if (eventId === undefined) return section === undefined ? view : { ...view, section };
	if (section === undefined || section === "trace")
		return { ...view, section: "trace", mode: "tree", selectedId: eventId };
	return { ...view, section, selectedId: eventId };
}

/** Where a session view opens: where it was left, then the jump asked of it (it wins over what was saved). */
export function initialNavigation(saved: SessionViewState, jump: SessionJump | null): Navigation {
	const start: Navigation = {
		section: saved.section,
		mode: saved.mode,
		selectedId: saved.selectedId,
		intent: null,
		jump: 0,
		reveal: false,
		seen: new Set(),
	};
	return jump === null ? moved(start, {}) : requested(moved(start, {}), jump);
}

/** What an Overview link asks of the session view. */
export interface OverviewRoute {
	trace: (mode: TraceMode, events: readonly string[]) => void;
	section: (section: Exclude<Section, "trace" | "overview">) => void;
	/** *Cost & context* scrolled to its context half. */
	context: () => void;
	chain: (index: number) => void;
	file: (path: string) => void;
	findings: () => void;
}

export function routeOverviewLink(link: OverviewLink, route: OverviewRoute): void {
	switch (link.to) {
		case "trace":
			route.trace(link.mode ?? "tree", link.events ?? []);
			return;
		case "errors":
			route.section("errors");
			if (link.chain !== undefined) route.chain(link.chain);
			return;
		case "cost":
			if (link.view === "context") route.context();
			else route.section("cost");
			return;
		case "files":
			route.section("files");
			if (link.path !== undefined) route.file(link.path);
			return;
		case "subagents":
			route.section("subagents");
			return;
		case "findings":
			route.findings();
			return;
	}
}
