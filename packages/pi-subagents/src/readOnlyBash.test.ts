import { expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ChildHandle } from "pi-delegation";
import { createReadOnlyBashGuard, readOnlyCommandViolation } from "./readOnlyBash";

test.each([
	"git status",
	"git status --short",
	"git diff HEAD~1 -- src/a.ts",
	"git --no-pager log --oneline -n 20",
	"git -C packages/x log --format='%H %s'",
	"git show HEAD:package.json",
	"git blame -L 10,20 src/a.ts",
	"git rev-parse --abbrev-ref HEAD",
	"git ls-files '*.ts'",
	"git branch --show-current",
	"rg -n 'createChild' packages",
	"rg --files | wc -l",
	"grep -rn foo src",
	"ls -la",
	"ls *.md",
	"cat README.md | head -40",
	"tail -n 5 log.txt",
	"wc -l src/a.ts src/b.ts",
	"find . -name '*.ts' -not -path './node_modules/*'",
	"cd packages && git log -1",
	"git diff --stat || git status",
	"git log 2>/dev/null | head",
	"git diff 2>&1 | head -50",
	"ls >/dev/null",
	"sort -u names.txt | uniq -c",
	"gh pr view 123 --json title",
	"gh search code createChild",
	"gh api repos/x/y/pulls --paginate --jq '.[].title'",
	"gh api -X GET repos/x/y -H 'Accept: application/json'",
	"gh status",
	"glab mr view 12",
	"glab mr diff 12",
	"glab issue list --label bug",
	"glab ci status",
	"glab api projects/1/merge_requests --method GET",
	'rg "end$" src',
	"jq .name package.json",
	'echo "done"',
])("allows %s", (command) => {
	expect(readOnlyCommandViolation(command)).toBeUndefined();
});

test.each([
	["rm -rf build", '"rm" is not a read-only command'],
	["ls > out.txt", "redirect to a file"],
	["git log >> out.txt", "redirect to a file"],
	["ls &>out.txt", "redirect to a file"],
	["ls 1>&out.txt", "redirect to a file"],
	["ls; rm x", 'chaining with ";"'],
	["ls\nrm x", 'chaining with ";"'],
	["ls && rm x", '"rm" is not a read-only command'],
	["ls || touch x", '"touch" is not a read-only command'],
	["echo $(rm x)", "shell expansion"],
	["echo `rm x`", "command substitution"],
	['echo "$(rm x)"', "shell expansion"],
	['echo "`rm x`"', "command substitution"],
	["sleep 100 &", 'background "&"'],
	["cat a | sh", '"sh" is not a read-only command'],
	["cat a |& tee b", '"|&"'],
	["git diff --output=patch.diff", "git --output writes a file"],
	["git log --output out", "git --output writes a file"],
	["git commit -m x", "git commit is not read-only"],
	["git -c core.pager=sh log", "git option -c before the subcommand"],
	["git branch new-branch", "git branch new-branch (only listing is read-only)"],
	["git grep -Ovim foo", "git grep -O runs a pager command"],
	["git log *", "an unquoted wildcard or brace here could expand into an option; quote it"],
	[
		"git log {--output=x,}",
		"an unquoted wildcard or brace here could expand into an option; quote it",
	],
	["find . -exec rm {} \\;", "find -exec"],
	["find . -delete", "find -delete"],
	["find . -fprint out", "find -fprint"],
	["rg --pre ./run.sh foo", "rg --pre runs a command"],
	["sort -o out.txt in.txt", "sort -o writes a file"],
	["sort --compress-program=sh in", "sort -o writes a file"],
	["uniq in.txt out.txt", "uniq with an output file writes it"],
	["gh pr create", "gh pr create is not read-only"],
	["gh api repos/x/y -X DELETE", "gh api DELETE is not a GET"],
	["gh api repos/x/y --method=POST", "gh api POST is not a GET"],
	["gh api repos/x/y/issues -f title=x", "gh api -f can send data; only GET reads are allowed"],
	["gh api graphql --input q.json", "gh api --input can send data; only GET reads are allowed"],
	["glab api projects/1/issues -XPOST", "glab api POST is not a GET"],
	["glab mr merge 3", "glab mr merge is not read-only"],
	["glab repo clone x/y", "glab repo clone is not read-only"],
	["gh pr checkout 1", "gh pr checkout is not read-only"],
	["GIT_EXTERNAL_DIFF=evil git diff", "an environment assignment"],
	["cat < secret", "input redirection"],
	["diff <(ls) <(ls)", "input redirection"],
	["(rm x)", "subshell"],
	["echo $HOME", "shell expansion"],
	[`echo \${HOME}`, "shell expansion"],
	["echo 'unterminated", "unterminated quote"],
	["ls |", "an empty command"],
	["", "an empty command"],
	["/bin/rm x", '"/bin/rm" is not a read-only command'],
	["xargs rm", '"xargs" is not a read-only command'],
	["sed -i s/a/b/ f", '"sed" is not a read-only command'],
])("rejects %j", (command, reason) => {
	expect(readOnlyCommandViolation(command)).toBe(reason);
});

function child(profile: unknown): ChildHandle {
	return { record: { info: { createdBy: "tool:Agent", profile } } } as unknown as ChildHandle;
}

function guardHook(found: ChildHandle | undefined) {
	let hook: ((event: unknown, ctx: ExtensionContext) => unknown) | undefined;
	const pi = {
		on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => {
			if (event === "tool_call") hook = handler;
		},
	} as unknown as ExtensionAPI;
	void createReadOnlyBashGuard((sessionId) => (sessionId === "child-1" ? found : undefined))(pi);
	const ctx = { sessionManager: { getSessionId: () => "child-1" } } as unknown as ExtensionContext;
	return (toolName: string, command: string) =>
		hook?.({ type: "tool_call", toolCallId: "t1", toolName, input: { command } }, ctx);
}

const READ_ONLY = {
	relation: "worker",
	access: "read-only",
	ask: "none",
	spawn: { depth: 0, agents: "all" },
	backgroundCommands: false,
	budget: {},
};

test("the guard blocks a read-only child's mutating bash with a do-not-retry tool error", () => {
	const call = guardHook(child(READ_ONLY));
	const blocked = call("bash", "touch x") as { block: boolean; reason: string };
	expect(blocked.block).toBe(true);
	expect(blocked.reason).toContain("Blocked: this subagent has read-only access");
	expect(blocked.reason).toContain('"touch" is not a read-only command');
	expect(blocked.reason).toContain("Do not retry this command");
	expect(call("bash", "git status")).toBeUndefined();
	expect(call("read", "touch x")).toBeUndefined();
});

test("the guard leaves edit children, unknown sessions and foreign records alone", () => {
	expect(guardHook(child({ ...READ_ONLY, access: "edit" }))("bash", "touch x")).toBeUndefined();
	expect(guardHook(undefined)("bash", "touch x")).toBeUndefined();
	expect(guardHook(child(undefined))("bash", "touch x")).toBeUndefined();
});

test.each([
	["bun run test", []],
	["bun run test src/a.test.ts", []],
	["bun run lint && bun run typecheck", []],
	["bun run test 2>&1 | tail -40", []],
	["git diff --stat && bun run test", []],
])("a verify check %s runs", (command) => {
	expect(
		readOnlyCommandViolation(command, {
			checks: ["bun run test", "bun run lint", "bun run typecheck"],
		}),
	).toBeUndefined();
});

test.each([
	["bun run test -u", "the check takes no extra option (-u)"],
	["bun run test --update-snapshots", "the check takes no extra option (--update-snapshots)"],
	[
		"bun run test *",
		"an unquoted wildcard or brace after a check could expand into an option; quote it",
	],
	["bun run build", '"bun" is not a read-only command'],
	["bun run test > out.txt", "redirect to a file"],
	["bun run test; rm x", 'chaining with ";"'],
	["bun run test && touch x", '"touch" is not a read-only command'],
	["bun", '"bun" is not a read-only command'],
])("a verify check rejects %s", (command, reason) => {
	expect(readOnlyCommandViolation(command, { checks: ["bun run test"] })).toBe(reason);
});

test("checks are not read-only commands: without them a check is rejected", () => {
	expect(readOnlyCommandViolation("bun run test")).toBe('"bun" is not a read-only command');
});

test("the guard runs a verify child's checks and still blocks writes", () => {
	const call = guardHook(
		child({ ...READ_ONLY, access: "verify", depth: 1, checks: ["bun run test"] }),
	);
	expect(call("bash", "bun run test src/x.test.ts")).toBeUndefined();
	const blocked = call("bash", "touch x") as { block: boolean; reason: string };
	expect(blocked.block).toBe(true);
	expect(blocked.reason).toContain("may only read and run the project's checks");
	expect(blocked.reason).toContain("Checks: bun run test");
	const noChecks = guardHook(child({ ...READ_ONLY, access: "verify", depth: 1 }));
	expect((noChecks("bash", "bun run test") as { reason: string }).reason).toContain(
		"none are configured",
	);
	expect(guardHook(child(READ_ONLY))("bash", "bun run test")).toMatchObject({ block: true });
});
