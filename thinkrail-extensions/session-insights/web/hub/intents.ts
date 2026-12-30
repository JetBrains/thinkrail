import type { Translator } from "@thinkrail/extension-sdk/i18n";
import type { PanelHost } from "@thinkrail/extension-sdk/web";
import type { ComparedSession, ScopeKind } from "../load";
import type { SessionJump } from "../session/navigation";
import { SECTIONS, type Section, type SessionViewState } from "../session/viewState";
import type { InsightsSection } from "../viewState";
import type { HubAction, HubComparison } from "./state";

export const HUB_PANEL = "sessions";
export const SESSION_PANEL = "session";
export const COMPARE_PANEL = "compare";

/** A view of the whole project (or all projects) in the hub's navigation. */
export type ProjectView = "overview" | "sessions" | InsightsSection;

const SCOPES: readonly ScopeKind[] = ["project", "all"];

export const PROJECT_VIEWS: readonly ProjectView[] = [
	"overview",
	"sessions",
	"findings",
	"usage",
	"hotspots",
	"sequences",
	"ab",
];

/** What another tab can ask of the hub (`PanelHost.openPanel`'s `intent`, `PanelHost.onIntent`). */
export type HubIntent =
	| { kind: "session"; sessionId: string; eventId?: string; section?: Section; name?: string }
	| { kind: "compare"; a: string; b: string; nameA?: string; nameB?: string }
	| { kind: "project"; view: ProjectView; scope?: ScopeKind };

/** What a standalone session tab is asked: a section, an event, or both. */
export interface FocusIntent extends SessionJump {
	kind: "focus";
}

/** Where the views' links to other sessions, comparisons and project views go: inside the hub, or to it. */
export interface HubLinks {
	session: (session: { sessionId: string; name: string | null }, eventId?: string | null) => void;
	compare: (a: ComparedSession, b: ComparedSession) => void;
	project: (view: ProjectView, scope?: ScopeKind) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function oneOf<T extends string>(options: readonly T[], value: unknown): T | null {
	return options.find((option) => option === value) ?? null;
}

function optional<K extends string, V>(key: K, value: V | null): Partial<Record<K, V>> {
	return value === null ? {} : ({ [key]: value } as Partial<Record<K, V>>);
}

/** An intent sent to the hub, checked field by field; anything it cannot act on is `null`. */
export function parseHubIntent(value: unknown): HubIntent | null {
	if (!isRecord(value)) return null;
	switch (value.kind) {
		case "session": {
			const sessionId = id(value.sessionId);
			if (sessionId === null) return null;
			return {
				kind: "session",
				sessionId,
				...optional("eventId", id(value.eventId)),
				...optional("section", oneOf(SECTIONS, value.section)),
				...optional("name", id(value.name)),
			};
		}
		case "compare": {
			const a = id(value.a);
			const b = id(value.b);
			if (a === null || b === null || a === b) return null;
			return {
				kind: "compare",
				a,
				b,
				...optional("nameA", id(value.nameA)),
				...optional("nameB", id(value.nameB)),
			};
		}
		case "project": {
			const view = oneOf(PROJECT_VIEWS, value.view);
			if (view === null) return null;
			return { kind: "project", view, ...optional("scope", oneOf(SCOPES, value.scope)) };
		}
		default:
			return null;
	}
}

/** A standalone session tab's intent, checked field by field; one naming neither section nor event is `null`. */
export function parseFocusIntent(value: unknown): SessionJump | null {
	if (!isRecord(value) || value.kind !== "focus") return null;
	const jump: SessionJump = {
		...optional("section", oneOf(SECTIONS, value.section)),
		...optional("eventId", id(value.eventId)),
	};
	return jump.section === undefined && jump.eventId === undefined ? null : jump;
}

/** The standalone tab's intent that reopens a hub item's section and selection. */
export function focusIntent(view: SessionViewState): FocusIntent {
	return {
		kind: "focus",
		section: view.section,
		...optional("eventId", view.selectedId),
	};
}

/** The scope a session's findings live in: this project, or all projects for a session of another one. */
export function findingsScope(host: PanelHost, projectId: string | null): ScopeKind {
	return projectId !== null && projectId === host.scope.projectId ? "project" : "all";
}

function toHub(host: PanelHost, intent: HubIntent): void {
	host.openPanel(HUB_PANEL, {}, undefined, intent);
}

/** A standalone tab's links: each opens (or focuses) this workspace's hub with an intent. */
export function intentLinks(host: PanelHost): HubLinks {
	return {
		session: (session, eventId) =>
			toHub(host, {
				kind: "session",
				sessionId: session.sessionId,
				...optional("eventId", eventId ?? null),
				...optional("name", session.name),
			}),
		compare: (a, b) =>
			toHub(host, {
				kind: "compare",
				a: a.sessionId,
				b: b.sessionId,
				nameA: a.name,
				nameB: b.name,
			}),
		project: (view, scope) =>
			toHub(host, { kind: "project", view, ...optional("scope", scope ?? null) }),
	};
}

/**
 * *Open in new tab* for a hub session: its own tab, "Insights: <name>", reopened on the item's section
 * and selection; the answer is the action that removes the item from the hub.
 */
export function openSessionTab(
	host: PanelHost,
	t: Translator,
	sessionId: string,
	view: SessionViewState,
	name: string,
): HubAction {
	host.openPanel(
		SESSION_PANEL,
		{ sessionId },
		t("sessionInsights.hub.sessionTab", { name }),
		focusIntent(view),
	);
	return { type: "closeSession", sessionId };
}

/** *Open in new tab* for a hub comparison: its own tab, "Insights: A ↔ B"; the answer removes the item. */
export function openComparisonTab(host: PanelHost, t: Translator, item: HubComparison): HubAction {
	const unnamed = t("sessionInsights.hub.unnamed");
	host.openPanel(
		COMPARE_PANEL,
		{ a: item.a, b: item.b },
		t("sessionInsights.hub.compareTab", { a: item.nameA ?? unnamed, b: item.nameB ?? unnamed }),
	);
	return { type: "closeComparison", a: item.a, b: item.b };
}
