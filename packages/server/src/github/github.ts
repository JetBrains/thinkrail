import { compile, lit, map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type { GhSetupProblem, GithubAuthStatus } from "@thinkrail/contracts";
import { keepValidFields, parseJson } from "@thinkrail/shared/checkedJson";
import { runBounded } from "../subprocess";

const GH_PROBE_TIMEOUT_MS = 8_000;
const GH_STATUS = ["gh", "auth", "status", "--hostname", "github.com"];
const SIGNED_OUT: GithubAuthStatus = { connected: false };
const UNVERIFIED: GithubAuthStatus = { connected: false, unverified: true };

const authReply = compile(obj({ hosts: map(unknown()) }, { open: true }));
const activeAccount = compile(
	obj(
		{
			active: lit(true),
			state: opt(str()),
			error: opt(str()),
			login: opt(str()),
			scopes: opt(str()),
		},
		{ open: true },
	),
);

function runGh(argv: string[]) {
	return runBounded(argv, {
		timeoutMs: GH_PROBE_TIMEOUT_MS,
		env: { ...process.env, CLICOLOR_FORCE: "0", GH_FORCE_TTY: undefined },
	});
}

async function probeGhAuth(): Promise<GithubAuthStatus | "missing"> {
	const json = await runGh([...GH_STATUS, "--active", "--json", "hosts"]);
	if (json.launchFailed) return "missing";
	if (json.ok) return ghAuthFromJson(json.out);
	if (json.timedOut) return UNVERIFIED;
	return ghAuthFromText(await runGh(GH_STATUS));
}

export function ghAuthFromJson(out: string): GithubAuthStatus {
	const reply = parseJson(out);
	if (!authReply.check(reply)) return UNVERIFIED;
	const accounts = reply.hosts["github.com"];
	if (accounts === undefined) return SIGNED_OUT;
	const active = Array.isArray(accounts)
		? accounts.map((account) => keepValidFields(account, activeAccount)).find(Boolean)
		: undefined;
	if (active?.state === "success") return signedIn(active.login, active.scopes);
	if (active?.state === "refresh_expired") return SIGNED_OUT;
	if (active?.state === "error" && active.error?.startsWith("HTTP 401:")) return SIGNED_OUT;
	return UNVERIFIED;
}

export function ghAuthFromText(run: { ok: boolean; out: string; err: string }): GithubAuthStatus {
	const text = `${run.out}\n${run.err}`;
	const accountLine = /Logged in to|Failed to log in to|Timeout trying to log in to/.exec(text);
	if (run.ok && accountLine?.[0] === "Logged in to") return parseGhAuthStatus(text);
	return /not logged into any|not found among authenticated GitHub hosts/.test(text)
		? SIGNED_OUT
		: UNVERIFIED;
}

export function parseGhAuthStatus(text: string): GithubAuthStatus {
	return signedIn(
		/Logged in to \S+ (?:account |as )?([\w-]+)/.exec(text)?.[1],
		/Token scopes:\s*(.+)/.exec(text)?.[1],
	);
}

function signedIn(login: string | undefined, scopes: string | undefined): GithubAuthStatus {
	const parsed = (scopes ?? "")
		.split(",")
		.map((scope) => scope.trim().replace(/^['"]|['"]$/g, ""))
		.filter(Boolean);
	return {
		connected: true,
		...(login ? { login } : {}),
		...(parsed.length > 0 ? { scopes: parsed } : {}),
	};
}

export async function githubAuthStatus(): Promise<GithubAuthStatus> {
	if (process.env.THINKRAIL_GH_OFFLINE === "1") return { connected: false };
	const auth = await probeGhAuth();
	return auth === "missing" ? SIGNED_OUT : auth;
}

export function githubRefresh(): Promise<GithubAuthStatus> {
	return githubAuthStatus();
}

export async function ghSetupProblem(): Promise<GhSetupProblem | null> {
	if (process.env.THINKRAIL_GH_OFFLINE === "1") return null;
	const auth = await probeGhAuth();
	if (auth === "missing") return "missing";
	return auth.connected || auth.unverified ? null : "unauthenticated";
}
