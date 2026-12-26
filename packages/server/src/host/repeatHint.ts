import { realpathSync } from "node:fs";
import type {
	AuthoredFile,
	AuthoringReload,
	AuthoringScope,
	AuthoringTargets,
	RepeatHintAction,
	RepeatMatch,
} from "@thinkrail/contracts";
import { REPEAT_HINT_ACTIONS } from "@thinkrail/contracts";
import { getSessionCommands, invalidateSkillCommandCache, requestSessionReload } from "../agent";
import { appendRule, coveredSkillBodies, createSkill, ruleTargets, skillRoots } from "../authoring";
import {
	findRepeat,
	getHistoryIndex,
	type HistoryIndex,
	type MutedRepeat,
	mutedRepeatOf,
} from "../history";
import { logger } from "../log";
import { loadRepeatHintMuted, saveRepeatHintMuted } from "../persistence";
import { getConfig } from "../settings";
import { getTemplate, listTemplates, templateDirs } from "../templates";
import { additionalCapture, captureAdditional } from "./productAnalytics";

const log = logger("host");
const RECENT_MATCHES = 64;
const recentMatches = new Map<string, MutedRepeat>();

function rememberMatch(fingerprint: string, text: string): void {
	recentMatches.delete(fingerprint);
	recentMatches.set(fingerprint, mutedRepeatOf(text));
	while (recentMatches.size > RECENT_MATCHES) {
		const oldest = recentMatches.keys().next().value;
		if (oldest === undefined) break;
		recentMatches.delete(oldest);
	}
}

function templateBodies(cwd: string | undefined): string[] {
	const dirs = templateDirs(cwd);
	const bodies: string[] = [];
	for (const info of listTemplates(dirs)) {
		try {
			bodies.push(getTemplate(dirs, info.name, info.scope).content);
		} catch {}
	}
	return bodies;
}

export async function checkRepeat(
	input: { text: string; sessionId?: string; cwd?: string },
	index: Pick<HistoryIndex, "sessions"> = getHistoryIndex(),
	mayRead?: (sessionId: string) => boolean,
): Promise<{ match: RepeatMatch | null; indexing?: boolean }> {
	if (!getConfig().repeatHints) return { match: null };
	const { sessions, state } = await index.sessions();
	const match = findRepeat({
		text: input.text,
		...(input.sessionId ? { sessionId: input.sessionId } : {}),
		sessions,
		...(mayRead ? { mayRead } : {}),
		muted: loadRepeatHintMuted(),
		covered: [...templateBodies(input.cwd), ...coveredSkillBodies(input.cwd)],
	});
	if (match) rememberMatch(match.fingerprint, input.text);
	return state === "cold" && !match ? { match, indexing: true } : { match };
}

const MUTING: ReadonlySet<RepeatHintAction> = new Set(["never", "skill", "template", "rule"]);

function mute(fingerprint: string): void {
	const muted = loadRepeatHintMuted().filter((entry) => entry.fingerprint !== fingerprint);
	const recent = recentMatches.get(fingerprint);
	muted.push({ fingerprint, shingles: recent ? [...recent.shingles] : [] });
	saveRepeatHintMuted(muted);
}

export function reportRepeatHint(action: RepeatHintAction, fingerprint: string | undefined): void {
	if (!REPEAT_HINT_ACTIONS.includes(action))
		throw new Error(`unknown repeat-hint action: ${action}`);
	if (fingerprint && MUTING.has(action)) mute(fingerprint);
	captureAdditional(additionalCapture(), { name: "repeat_hint", params: { action } });
}

export function authoringTargetsFor(cwd: string | undefined): AuthoringTargets {
	const skills = skillRoots(cwd);
	const templates = templateDirs(cwd);
	return {
		skills,
		templates: {
			global: templates.globalDir,
			...(templates.projectDir ? { project: templates.projectDir } : {}),
		},
		rules: ruleTargets(cwd),
	};
}

function samePath(a: string, b: string): boolean {
	const real = (path: string) => {
		try {
			return realpathSync(path);
		} catch {
			return path;
		}
	};
	return a === b || real(a) === real(b);
}

/**
 * The file is already written: a reload failure is logged and reported as `none`, never thrown. After a
 * reload, `expect` names the command that must now run the saved file, else `unavailable`.
 */
export async function reloadAfterSave(
	sessionId: string | undefined,
	expect?: { command: string; path: string },
): Promise<AuthoringReload> {
	if (!sessionId) return "none";
	try {
		const disposition = await requestSessionReload(sessionId);
		if (disposition !== "reloaded" || !expect) return disposition;
		const command = getSessionCommands(sessionId).find((entry) => entry.name === expect.command);
		return command && samePath(command.sourceInfo.path, expect.path) ? "reloaded" : "unavailable";
	} catch (error) {
		log.warn("resource reload after a repeat-hint save failed", error);
		return "none";
	}
}

export async function createSkillFor(input: {
	scope: AuthoringScope;
	name: string;
	content: string;
	cwd?: string;
	sessionId?: string;
}): Promise<AuthoredFile> {
	const path = createSkill({
		scope: input.scope,
		name: input.name,
		content: input.content,
		...(input.cwd ? { cwd: input.cwd } : {}),
	});
	invalidateSkillCommandCache();
	return {
		path,
		reload: await reloadAfterSave(input.sessionId, { command: `skill:${input.name}`, path }),
	};
}

export async function appendRuleFor(input: {
	scope: AuthoringScope;
	text: string;
	cwd?: string;
	sessionId?: string;
}): Promise<AuthoredFile> {
	const path = appendRule({
		scope: input.scope,
		text: input.text,
		...(input.cwd ? { cwd: input.cwd } : {}),
	});
	return { path, reload: await reloadAfterSave(input.sessionId) };
}
