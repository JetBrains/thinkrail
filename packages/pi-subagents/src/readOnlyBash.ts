import { type ExtensionFactory, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import type { ChildHandle } from "pi-delegation";
import { isCapabilityProfile, isNodeProfile, writes } from "./profile";

interface Word {
	text: string;
	glob: boolean;
}

type Rule = (args: readonly Word[]) => string | undefined;

const PLAIN_COMMANDS = [
	"cat",
	"head",
	"tail",
	"wc",
	"ls",
	"grep",
	"egrep",
	"fgrep",
	"pwd",
	"echo",
	"stat",
	"du",
	"basename",
	"dirname",
	"realpath",
	"readlink",
	"which",
	"cut",
	"tr",
	"nl",
	"diff",
	"cmp",
	"comm",
	"jq",
	"true",
	"cd",
];

const GIT_READ_SUBCOMMANDS = [
	"status",
	"diff",
	"log",
	"show",
	"blame",
	"rev-parse",
	"ls-files",
	"ls-tree",
	"grep",
	"shortlog",
	"describe",
	"rev-list",
	"cat-file",
	"merge-base",
	"diff-tree",
	"name-rev",
	"show-ref",
	"for-each-ref",
];
const GIT_BRANCH_LIST_FLAGS = [
	"--show-current",
	"-a",
	"--all",
	"-r",
	"--remotes",
	"-v",
	"-vv",
	"--verbose",
	"--list",
];
const GH_GROUPS = ["pr", "issue", "run", "release", "repo", "workflow", "label", "gist"];
const GH_READ_ACTIONS = ["view", "list", "diff", "checks", "status"];
const GLAB_GROUPS = ["mr", "issue", "release", "repo", "label", "ci", "pipeline"];
const GLAB_READ_ACTIONS = ["view", "list", "diff", "status"];
const API_VALUE_FLAGS = [
	"-H",
	"--header",
	"-q",
	"--jq",
	"-t",
	"--template",
	"--hostname",
	"--cache",
];
const API_FLAGS = ["--paginate", "--slurp", "-i", "--include", "--silent", "--verbose"];
const API_METHOD_FLAGS = ["-X", "--method"];
const FIND_WRITES = [
	"-exec",
	"-execdir",
	"-ok",
	"-okdir",
	"-delete",
	"-fprint",
	"-fprint0",
	"-fprintf",
	"-fls",
];

function noGlobs(args: readonly Word[]): string | undefined {
	return args.some((arg) => arg.glob)
		? "an unquoted wildcard or brace here could expand into an option; quote it"
		: undefined;
}

function git(args: readonly Word[]): string | undefined {
	let index = 0;
	while (args[index]?.text.startsWith("-")) {
		const option = args[index]?.text;
		if (option === "-C") index += 2;
		else if (option === "--no-pager" || option === "-P") index += 1;
		else return `git option ${option} before the subcommand`;
	}
	const subcommand = args[index]?.text;
	const rest = args.slice(index + 1);
	if (subcommand === "branch") {
		const flag = rest.find((arg) => !GIT_BRANCH_LIST_FLAGS.includes(arg.text));
		return flag ? `git branch ${flag.text} (only listing is read-only)` : undefined;
	}
	if (subcommand === undefined || !GIT_READ_SUBCOMMANDS.includes(subcommand))
		return `git ${subcommand ?? "without a subcommand"} is not read-only`;
	if (rest.some((arg) => arg.text === "--output" || arg.text.startsWith("--output=")))
		return "git --output writes a file";
	if (
		subcommand === "grep" &&
		rest.some((arg) => arg.text.startsWith("-O") || arg.text.startsWith("--open-files-in-pager"))
	)
		return "git grep -O runs a pager command";
	return noGlobs(args);
}

function apiGet(cli: string, args: readonly Word[]): string | undefined {
	let endpoint = false;
	for (let index = 0; index < args.length; index++) {
		const text = args[index]?.text ?? "";
		const [flag = "", inline] = text.startsWith("--") ? text.split(/=(.*)/s, 2) : [text];
		if (API_METHOD_FLAGS.includes(flag) || /^-X./.test(text)) {
			const method =
				inline ?? (text.startsWith("-X") && text.length > 2 ? text.slice(2) : args[++index]?.text);
			if (method?.toUpperCase() !== "GET")
				return `${cli} api ${method ?? "without a method"} is not a GET`;
		} else if (API_VALUE_FLAGS.includes(flag)) {
			if (inline === undefined) index++;
		} else if (!API_FLAGS.includes(text)) {
			if (text.startsWith("-"))
				return `${cli} api ${text} can send data; only GET reads are allowed`;
			if (endpoint) return `${cli} api takes one endpoint`;
			endpoint = true;
		}
	}
	return noGlobs(args);
}

function hostCli(cli: string, groups: readonly string[], actions: readonly string[]): Rule {
	return (args) => {
		const [group, action] = args.map((arg) => arg.text);
		if (group === "api") return apiGet(cli, args.slice(1));
		if (group === "search" && cli === "gh") return noGlobs(args);
		if (group === "status" && args.length === 1) return undefined;
		if (!group || !groups.includes(group))
			return `${cli} ${group ?? "without a command"} is not read-only`;
		if (!action || !actions.includes(action))
			return `${cli} ${group} ${action ?? "without an action"} is not read-only`;
		return noGlobs(args);
	};
}

const RULES: Record<string, Rule> = {
	...Object.fromEntries(PLAIN_COMMANDS.map((name): [string, Rule] => [name, () => undefined])),
	git,
	rg: (args) =>
		args.some((arg) => arg.text.startsWith("--pre")) ? "rg --pre runs a command" : noGlobs(args),
	find: (args) => {
		const write = args.find((arg) => FIND_WRITES.includes(arg.text));
		return write ? `find ${write.text}` : noGlobs(args);
	},
	sort: (args) =>
		args.some(
			(arg) =>
				arg.text.startsWith("--output") ||
				arg.text.startsWith("--compress-program") ||
				/^-[^-]*o/.test(arg.text),
		)
			? "sort -o writes a file"
			: noGlobs(args),
	uniq: (args) =>
		args.filter((arg) => !arg.text.startsWith("-")).length > 1
			? "uniq with an output file writes it"
			: noGlobs(args),
	gh: hostCli("gh", GH_GROUPS, GH_READ_ACTIONS),
	glab: hostCli("glab", GLAB_GROUPS, GLAB_READ_ACTIONS),
};

const NAME_START = /[A-Za-z0-9_@*#?!${(-]/;

class Rejected extends Error {}

function tokenize(command: string): Word[][] {
	const segments: Word[][] = [[]];
	let word: Word | undefined;
	const segment = () => segments[segments.length - 1] ?? [];
	const append = (text: string, glob = false) => {
		word ??= { text: "", glob: false };
		word.text += text;
		word.glob ||= glob;
	};
	const endWord = () => {
		if (word) segment().push(word);
		word = undefined;
	};
	const reject = (reason: string): never => {
		throw new Rejected(reason);
	};
	const redirect = (from: number): number => {
		let i = from;
		if (command[i] === ">") i++;
		if (command[i] === "&") {
			const fd = command.slice(i + 1).match(/^\d+/)?.[0];
			if (!fd) reject("redirect to a file");
			return i + 1 + (fd?.length ?? 0);
		}
		while (command[i] === " " || command[i] === "\t") i++;
		const target = command.slice(i).match(/^[^\s|&;<>()]+/)?.[0];
		if (target !== "/dev/null") reject("redirect to a file");
		return i + (target?.length ?? 0);
	};
	let i = 0;
	while (i < command.length) {
		const char = command[i] ?? "";
		const next = command[i + 1] ?? "";
		if (char === " " || char === "\t") {
			endWord();
			i++;
		} else if (char === "\\") {
			if (next === "\n") i += 2;
			else {
				append(next);
				i += 2;
			}
		} else if (char === "'") {
			const close = command.indexOf("'", i + 1);
			if (close < 0) reject("unterminated quote");
			append(command.slice(i + 1, close));
			i = close + 1;
		} else if (char === '"') {
			i++;
			append("");
			while (command[i] !== '"') {
				const inner = command[i];
				if (inner === undefined) reject("unterminated quote");
				if (inner === "`") reject("command substitution");
				if (inner === "$" && NAME_START.test(command[i + 1] ?? "")) reject("shell expansion");
				if (inner === "\\" && '"\\$`\n'.includes(command[i + 1] ?? "")) {
					append(command[i + 1] ?? "");
					i += 2;
				} else {
					append(inner ?? "");
					i++;
				}
			}
			i++;
		} else if (char === "`") reject("command substitution");
		else if (char === "$" && (NAME_START.test(next) || next === "'")) reject("shell expansion");
		else if (char === ";" || char === "\n" || char === "\r") reject('chaining with ";"');
		else if (char === "(" || char === ")") reject("subshell");
		else if (char === "<") reject("input redirection");
		else if (char === ">") {
			if (word && /^\d+$/.test(word.text) && !word.glob) word = undefined;
			else endWord();
			i = redirect(i + 1);
		} else if (char === "&" && next === ">") {
			endWord();
			i = redirect(i + 2);
		} else if (char === "&" && next !== "&") reject('background "&"');
		else if (char === "|" && next === "&") reject('"|&"');
		else if (char === "|" || char === "&") {
			endWord();
			segments.push([]);
			i += next === char ? 2 : 1;
		} else {
			append(char, "*?[{".includes(char));
			i++;
		}
	}
	endWord();
	return segments;
}

function checkWords(check: string): Word[] | undefined {
	try {
		const segments = tokenize(check);
		const [only] = segments;
		return segments.length === 1 && only && only.length > 0 && !only.some((word) => word.glob)
			? only
			: undefined;
	} catch (error) {
		if (error instanceof Rejected) return undefined;
		throw error;
	}
}

function checkViolation(words: readonly Word[], checks: readonly Word[][]): string | undefined {
	let violation: string | undefined = "not a check";
	for (const check of checks) {
		const prefix =
			words.length >= check.length &&
			check.every((word, index) => {
				const actual = words[index];
				return actual !== undefined && !actual.glob && actual.text === word.text;
			});
		if (!prefix) continue;
		const extra = words.slice(check.length);
		const option = extra.find((word) => word.text.startsWith("-"));
		if (option) violation = `the check takes no extra option (${option.text})`;
		else if (extra.some((word) => word.glob))
			violation =
				"an unquoted wildcard or brace after a check could expand into an option; quote it";
		else return undefined;
	}
	return violation;
}

export interface ReadOnlyCommandOptions {
	checks?: readonly string[];
}

export function readOnlyCommandViolation(
	command: string,
	options: ReadOnlyCommandOptions = {},
): string | undefined {
	let segments: Word[][];
	try {
		segments = tokenize(command);
	} catch (error) {
		if (error instanceof Rejected) return error.message;
		throw error;
	}
	const checks = (options.checks ?? []).map(checkWords).filter((words) => words !== undefined);
	for (const words of segments) {
		const check = checkViolation(words, checks);
		if (check === undefined) continue;
		if (check !== "not a check") return check;
		const [name, ...args] = words;
		if (!name) return "an empty command";
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(name.text)) return "an environment assignment";
		const rule = name.glob ? undefined : RULES[name.text];
		if (!rule) return `"${name.text}" is not a read-only command`;
		const violation = rule(args);
		if (violation) return violation;
	}
	return undefined;
}

const ALLOWED_READS =
	"git status/diff/log/show/blame/rev-parse/ls-files/grep and similar reads, rg, grep, ls, cat, head, tail, wc, find without -exec/-delete, sort, uniq, cut, diff, jq, gh and glab view/list/diff/status and api GET";

export function readOnlyBashError(violation: string, checks?: readonly string[]): string {
	const scope =
		checks === undefined
			? "this subagent has read-only access, so bash runs only read-only commands"
			: "this subagent may only read and run the project's checks, so bash runs only read-only commands and those checks";
	const runChecks =
		checks === undefined
			? ""
			: ` Checks: ${checks.length > 0 ? checks.join("; ") : "none are configured"}, with extra arguments that do not start with "-".`;
	return `Blocked: ${scope} (${violation}). Allowed: ${ALLOWED_READS}; join them with |, && or ||; redirect only to /dev/null. No ";", "&", "$(…)", backticks or variables.${runChecks} Do not retry this command; use an allowed form or the read/grep/find/ls tools.`;
}

export function createReadOnlyBashGuard(
	findChild: (sessionId: string) => ChildHandle | undefined,
): ExtensionFactory {
	return createProfileBashGuard((sessionId) => findChild(sessionId)?.record.info.profile);
}

/** The read-only bash guard keyed by a session's profile, for sessions that are not delegation children. */
export function createProfileBashGuard(
	profileOf: (sessionId: string) => unknown,
): ExtensionFactory {
	return (pi) => {
		pi.on("tool_call", (event, ctx) => {
			if (!isToolCallEventType("bash", event)) return undefined;
			const profile = profileOf(ctx.sessionManager.getSessionId());
			if (!isCapabilityProfile(profile) || writes(profile.access)) return undefined;
			const checks =
				profile.access === "verify"
					? ((isNodeProfile(profile) ? profile.checks : undefined) ?? [])
					: undefined;
			const command = event.input.command;
			const violation =
				typeof command === "string"
					? readOnlyCommandViolation(command, checks === undefined ? {} : { checks })
					: "no command";
			return violation ? { block: true, reason: readOnlyBashError(violation, checks) } : undefined;
		});
	};
}
