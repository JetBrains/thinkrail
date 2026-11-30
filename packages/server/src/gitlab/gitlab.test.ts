import { afterEach, expect, test } from "bun:test";
import {
	gitlabAuthStatus,
	gitlabRefresh,
	gitlabStatusFromProbe,
	parseGlabAuthStatus,
} from "./gitlab";

const saved = process.env.THINKRAIL_GITLAB_OFFLINE;
afterEach(() => {
	if (saved === undefined) delete process.env.THINKRAIL_GITLAB_OFFLINE;
	else process.env.THINKRAIL_GITLAB_OFFLINE = saved;
});

test("parseGlabAuthStatus reflects whether a GitLab host is authenticated", () => {
	expect(
		parseGlabAuthStatus(
			"gitlab.com\n  ✓ Logged in to gitlab.com as octocat (oauth_token)\n  ✓ Token: glpat-secret",
		),
	).toEqual({ connected: true });
	expect(parseGlabAuthStatus("You are not logged into any GitLab hosts")).toEqual({
		connected: false,
	});
});

test("an authenticated instance stays connected when another configured host fails", () => {
	const result = gitlabStatusFromProbe({
		ok: false,
		out: "gitlab.com\n  x API call failed: 401 Unauthorized",
		err: "192.168.110.77:8929\n  ✓ Logged in to 192.168.110.77:8929 as octocat (keyring)",
	});
	expect(result).toEqual({ connected: true });
	expect(gitlabStatusFromProbe({ ok: false, out: "", err: "glab failed" })).toEqual({
		connected: false,
	});
});

test("offline status and refresh report disconnected without invoking glab", async () => {
	process.env.THINKRAIL_GITLAB_OFFLINE = "1";
	expect(await gitlabAuthStatus()).toEqual({ connected: false });
	expect(await gitlabRefresh()).toEqual({ connected: false });
});
