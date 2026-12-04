import { expect, test } from "bun:test";
import { MATRIX_PROTOCOL_VERSION } from "@thinkrail/contracts";
import { EN } from "@thinkrail/locales";
import { renderToStaticMarkup } from "react-dom/server";
import { useAppStore } from "@/store";
import { GithubStatusView, githubProbe } from "./GithubSettings";

test("Integrations includes Matrix on supported hosts without a nested settings page", () => {
	const initial = useAppStore.getInitialState();
	const previous = initial.protocolVersion;
	initial.protocolVersion = MATRIX_PROTOCOL_VERSION;
	try {
		const markup = view({});
		expect(markup).toContain(String(EN["settings.gitlab.title"]));
		expect(markup).toContain(String(EN["settings.matrix.title"]));
		expect(markup.indexOf(String(EN["settings.github.title"]))).toBeLessThan(
			markup.indexOf(String(EN["settings.gitlab.title"])),
		);
		expect(markup.indexOf(String(EN["settings.gitlab.title"]))).toBeLessThan(
			markup.indexOf(String(EN["settings.matrix.title"])),
		);
		expect(markup).toContain('data-setting-id="matrix-integration"');
		expect(markup).not.toContain('data-testid="settings-matrix"');
	} finally {
		initial.protocolVersion = previous;
	}
});

const notConnected = String(EN["settings.github.notConnected"]).slice(0, "Not connected".length);
const view = (props: Partial<Parameters<typeof GithubStatusView>[0]>) =>
	renderToStaticMarkup(
		<GithubStatusView
			status={null}
			checking={false}
			failed={false}
			onRefresh={() => {}}
			{...props}
		/>,
	);

test("an unanswered probe renders a checking skeleton, never Not connected", () => {
	const markup = view({ checking: true });
	expect(markup).toContain('data-testid="skeleton-rows"');
	expect(markup).toContain(`aria-label="${EN["settings.github.checking"]}"`);
	expect(markup).not.toContain(notConnected);
	expect(markup).not.toContain("data-connected");
});

test("a rejected probe with no answer says it could not check, not that gh is signed out", () => {
	const markup = view({ failed: true });
	expect(markup).toContain(String(EN["settings.github.checkFailed"]).replaceAll("'", "&#x27;"));
	expect(markup).toContain('data-testid="settings-gh-refresh"');
	expect(markup).not.toContain(notConnected);
	expect(markup).not.toContain("data-connected");
});

test("a known answer renders as itself while a probe runs or after one fails", () => {
	const connected = view({
		status: { connected: true, login: "octo" },
		checking: true,
		failed: true,
	});
	expect(connected).toContain('data-connected="true"');
	expect(connected).toContain("octo");
	expect(connected).not.toContain(notConnected);

	const signedOut = view({ status: { connected: false }, failed: true });
	expect(signedOut).toContain('data-connected="false"');
	expect(signedOut).toContain(notConnected);
});

test("a rejection keeps the last answer and marks the check failed", () => {
	const known = { status: { connected: true, login: "octo" }, failed: false, pending: null };
	const checking = githubProbe(known, { type: "start", id: 1 });
	expect(checking.status).toEqual({ connected: true, login: "octo" });

	const rejected = githubProbe(checking, { type: "reject", id: 1 });
	expect(rejected).toEqual({
		status: { connected: true, login: "octo" },
		failed: true,
		pending: null,
	});

	const answered = githubProbe(githubProbe(rejected, { type: "start", id: 2 }), {
		type: "answer",
		id: 2,
		status: { connected: false },
	});
	expect(answered).toEqual({ status: { connected: false }, failed: false, pending: null });
});

test("an unverified answer is a failed check, not a sign-out", () => {
	const unverified = { connected: false, unverified: true } as const;
	const known = { status: { connected: true, login: "octo" }, failed: false, pending: null };
	expect(
		githubProbe(githubProbe(known, { type: "start", id: 1 }), {
			type: "answer",
			id: 1,
			status: unverified,
		}),
	).toEqual({ ...known, failed: true });

	const first = githubProbe(
		githubProbe({ status: null, failed: false, pending: null }, { type: "start", id: 1 }),
		{ type: "answer", id: 1, status: unverified },
	);
	expect(first).toEqual({ status: null, failed: true, pending: null });
	expect(view({ status: first.status, failed: first.failed })).not.toContain(notConnected);
});

test("only the latest request settles the probe", () => {
	let probe = githubProbe({ status: null, failed: false, pending: null }, { type: "start", id: 1 });
	probe = githubProbe(probe, { type: "start", id: 2 });
	probe = githubProbe(probe, { type: "answer", id: 2, status: { connected: true } });
	probe = githubProbe(probe, { type: "answer", id: 1, status: { connected: false } });
	probe = githubProbe(probe, { type: "reject", id: 1 });
	expect(probe).toEqual({ status: { connected: true }, failed: false, pending: null });

	const stillChecking = githubProbe(githubProbe(probe, { type: "start", id: 3 }), {
		type: "answer",
		id: 2,
		status: { connected: false },
	});
	expect(stillChecking.pending).toBe(3);
});

test("the CLI status is one Settings row: visible state and instruction, Refresh as its stop", () => {
	const markup = view({ status: { connected: false } });
	expect(markup).toContain('data-setting-row="github-cli"');
	expect(markup).toContain(`>${EN["settings.github.cli"]}</span>`);
	expect(markup).toContain(String(EN["settings.github.title"]));
	expect(markup).toContain('<code class="tr-code-text">gh auth login</code>');
	expect(markup).toMatch(/<button[^>]*tabindex="0"[^>]*data-testid="settings-gh-refresh"/);
	expect(markup).toMatch(/<button[^>]*data-size="m"[^>]*data-testid="settings-gh-refresh"/);
	expect(markup).not.toContain(" title=");

	const connected = view({ status: { connected: true, login: "octo" } });
	expect(connected).toContain(String(EN["settings.github.connected"]));
	expect(connected).toMatch(/data-setting-control=""[\s\S]*settings-gh-refresh/);
});
