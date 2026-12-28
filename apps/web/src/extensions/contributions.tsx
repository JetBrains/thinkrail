import type {
	ExtensionChord,
	ExtensionCommand,
	ExtensionShortcut,
	PanelDeclaration,
	WebExtension,
} from "@thinkrail/extension-api/web";
import { Component, type ReactNode, Suspense } from "react";
import {
	APP_LOCAL_COMMANDS,
	isAppLocalScope,
	KEYBINDINGS,
	localIds,
	SHORTCUT_CATALOG,
	SHORTCUT_SURFACES,
} from "../keybindings";
import { isMessageKey, nullProto } from "../lib";
import { clientErrorReport, reportClientError } from "../transport";

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const REACT_COMPONENT_OBJECTS = new Set([
	Symbol.for("react.memo"),
	Symbol.for("react.forward_ref"),
	Symbol.for("react.lazy"),
]);

export function isComponentType(value: unknown): boolean {
	if (typeof value === "function") return true;
	const kind = record(value) ? value.$$typeof : undefined;
	return typeof kind === "symbol" && REACT_COMPONENT_OBJECTS.has(kind);
}

function message(value: unknown) {
	return typeof value === "string" && isMessageKey(value);
}

const hostIds = new Set([
	...Object.keys(KEYBINDINGS),
	...APP_LOCAL_COMMANDS.map(({ id }) => id),
	...SHORTCUT_CATALOG.flatMap((entry) => [entry.id, ...localIds(entry)]),
]);
const hostAreas = new Set<string>(["thinkrail", ...SHORTCUT_SURFACES]);

function chord(value: unknown): value is ExtensionChord {
	return (
		record(value) &&
		typeof value.code === "string" &&
		typeof value.key === "string" &&
		["mod", "ctrl", "alt", "shift"].every(
			(key) => value[key] === undefined || typeof value[key] === "boolean",
		)
	);
}

/** Fields are read one by one: a declaration may be a class instance or use getters, which a spread loses. */
function chordOf({ code, key, mod, ctrl, alt, shift }: ExtensionChord): ExtensionChord {
	return {
		code,
		key,
		...(mod === undefined ? {} : { mod }),
		...(ctrl === undefined ? {} : { ctrl }),
		...(alt === undefined ? {} : { alt }),
		...(shift === undefined ? {} : { shift }),
	};
}

function panel(value: unknown, commands: readonly ExtensionCommand[]): value is PanelDeclaration {
	if (!record(value)) return false;
	const { title, keywords, icon, scopes, chatAction, wide, rail, badge, load } = value;
	return (
		message(title) &&
		(keywords === undefined || message(keywords)) &&
		isComponentType(icon) &&
		Array.isArray(scopes) &&
		scopes.length > 0 &&
		scopes.every((scope) => scope === "project" || scope === "session") &&
		(wide === undefined || wide === true) &&
		typeof load === "function" &&
		(chatAction === undefined ||
			(record(chatAction) &&
				message(chatAction.menuLabel) &&
				(chatAction.label === undefined || message(chatAction.label)) &&
				typeof chatAction.params === "function" &&
				(chatAction.intent === undefined || typeof chatAction.intent === "function"))) &&
		(rail === undefined ||
			(record(rail) &&
				(rail.label === undefined || message(rail.label)) &&
				(rail.command === undefined ||
					commands.some(({ id, scope }) => id === rail.command && scope === undefined)))) &&
		(badge === undefined ||
			(record(badge) && typeof badge.query === "string" && message(badge.label)))
	);
}

// Icons render in host controls, outside the panel's own error boundary.
export class ExtensionContributionBoundary extends Component<{
	children: ReactNode;
	reportId: string;
}> {
	override state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	override componentDidCatch(error: Error) {
		reportClientError(clientErrorReport("rejection", error, this.props.reportId));
	}
	override render() {
		return this.state.failed ? null : <Suspense fallback={null}>{this.props.children}</Suspense>;
	}
}

/** Read only contract fields. An invalid contribution rejects the entire new registration. */
export function shellContributions(
	name: string,
	candidate: Record<string, unknown>,
): WebExtension | null {
	const { title, description, globalOverlay, commands, shortcuts, panels } = candidate;
	const result: WebExtension = { name };
	if (hostAreas.has(name) && (commands !== undefined || shortcuts !== undefined)) return null;
	if (title !== undefined) {
		if (!message(title)) return null;
		result.title = title;
	}
	if (description !== undefined) {
		if (!message(description)) return null;
		result.description = description;
	}
	if (globalOverlay !== undefined) {
		if (!isComponentType(globalOverlay)) return null;
		result.globalOverlay = globalOverlay as NonNullable<WebExtension["globalOverlay"]>;
	}
	const ids = new Set<string>();
	const own = (id: unknown): id is string =>
		typeof id === "string" && id.startsWith(`${name}.`) && id.length > name.length + 1;
	if (commands !== undefined) {
		if (!Array.isArray(commands)) return null;
		const checked: ExtensionCommand[] = [];
		for (const command of commands) {
			if (!record(command)) return null;
			const { id, scope, title, chords } = command;
			if (
				!own(id) ||
				ids.has(id) ||
				hostIds.has(id) ||
				!message(title) ||
				(scope !== undefined && (!own(scope) || isAppLocalScope(scope))) ||
				!Array.isArray(chords) ||
				!chords.every(chord)
			)
				return null;
			ids.add(id);
			checked.push({
				id,
				title,
				chords: chords.map(chordOf),
				...(scope === undefined ? {} : { scope }),
			});
		}
		result.commands = checked;
	}
	if (shortcuts !== undefined) {
		if (!Array.isArray(shortcuts)) return null;
		const checked: ExtensionShortcut[] = [];
		for (const shortcut of shortcuts) {
			if (!record(shortcut)) return null;
			const { id, title, keys } = shortcut;
			if (
				!own(id) ||
				ids.has(id) ||
				hostIds.has(id) ||
				!message(title) ||
				!Array.isArray(keys) ||
				!keys.length ||
				!keys.every(chord)
			)
				return null;
			ids.add(id);
			const [first, ...rest] = keys;
			if (!first) return null;
			checked.push({ id, title, keys: [chordOf(first), ...rest.map(chordOf)] });
		}
		result.shortcuts = checked;
	}
	if (panels !== undefined) {
		if (!record(panels)) return null;
		const checked = nullProto<Record<string, PanelDeclaration>>();
		for (const [id, value] of Object.entries(panels)) {
			if (!id || !panel(value, result.commands ?? [])) return null;
			const { title, keywords, icon: Icon, scopes, chatAction, wide, rail, badge } = value;
			checked[id] = {
				title,
				scopes,
				...(keywords === undefined ? {} : { keywords }),
				...(chatAction === undefined ? {} : { chatAction }),
				...(wide === undefined ? {} : { wide }),
				...(rail === undefined ? {} : { rail }),
				...(badge === undefined ? {} : { badge }),
				load: () => value.load(),
				icon: (props) => (
					<ExtensionContributionBoundary reportId="extension-icon">
						<Icon {...props} />
					</ExtensionContributionBoundary>
				),
			};
		}
		result.panels = checked;
	}
	return result;
}
