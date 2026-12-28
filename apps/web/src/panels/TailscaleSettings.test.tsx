import { expect, test } from "bun:test";
import type { AccessTailscaleSettings, AccessTailscaleStatus } from "@thinkrail/contracts";
import { EN } from "@thinkrail/locales";
import { renderToStaticMarkup } from "react-dom/server";
import { parseTailnetLogins, TailscalePanel } from "./TailscaleSettings";

const OFF: AccessTailscaleSettings = { enabled: false, newPeople: "ask", serve: false };
const RUNNING: AccessTailscaleStatus = {
	available: true,
	selfDnsName: "box.example-tailnet.ts.net",
	tailnet: "example.com",
};

const panel = (
	settings: AccessTailscaleSettings,
	status: AccessTailscaleStatus | null = RUNNING,
	ownerLogins: readonly string[] = [],
	behindProxy = false,
) =>
	renderToStaticMarkup(
		<TailscalePanel
			status={status}
			settings={settings}
			ownerLogins={ownerLogins}
			behindProxy={behindProxy}
			onChange={() => {}}
		/>,
	);

const text = (key: keyof typeof EN) => String(EN[key]).replaceAll("'", "&#x27;");

const disabled = (markup: string, testId: string) =>
	new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(markup)?.[0].includes('disabled=""');

const rowIds = (markup: string) =>
	[...markup.matchAll(/data-setting-row="([^"]+)"/g)].map((match) => match[1]);

const ROWS = [
	"tailscale-status",
	"tailscale-identity",
	"tailscale-new-people",
	"tailscale-owner-logins",
	"tailscale-serve",
];

test("the panel shows what the host detects and the toggle; the rest waits disabled while it is off", () => {
	const markup = panel(OFF);
	expect(markup).toContain('data-testid="access-tailscale-group"');
	expect(markup).toContain("This host is box.example-tailnet.ts.net on the tailnet example.com.");
	expect(markup).toMatch(
		/role="switch" aria-checked="false"[^>]*data-testid="access-tailscale-toggle"/,
	);
	expect(disabled(markup, "access-tailscale-toggle")).toBe(false);
	expect(rowIds(markup)).toEqual(ROWS);
	for (const control of ["new-people", "owner-logins", "serve"]) {
		expect(disabled(markup, `access-tailscale-${control}`)).toBe(true);
	}
});

test("while on, it shows the default for new people, the owner's logins and serve trust", () => {
	const markup = panel({ enabled: true, newPeople: "prompter", serve: true }, RUNNING, [
		"me@example.com",
		"me@github",
	]);
	expect(rowIds(markup)).toEqual(ROWS);
	expect(disabled(markup, "access-tailscale-serve")).toBe(false);
	expect(disabled(markup, "access-tailscale-owner-logins")).toBe(false);
	expect(markup).toMatch(
		/role="switch" aria-checked="true"[^>]*data-testid="access-tailscale-toggle"/,
	);
	expect(markup).toMatch(
		new RegExp(
			`data-testid="access-tailscale-new-people"[^>]*>.*${text("settings.people.tailscale.newPeople.prompter")}`,
		),
	);
	expect(markup).toContain('value="me@example.com, me@github"');
	expect(markup).toMatch(
		/role="switch" aria-checked="true"[^>]*data-testid="access-tailscale-serve"/,
	);
});

test("behind another proxy, serve trust is off and one line says why", () => {
	const settings: AccessTailscaleSettings = { enabled: true, newPeople: "ask", serve: false };
	const markup = panel(settings, RUNNING, [], true);
	expect(disabled(markup, "access-tailscale-serve")).toBe(true);
	expect(disabled(markup, "access-tailscale-new-people")).toBe(false);
	expect(markup).toContain(text("settings.people.tailscale.serve.behindProxy"));
	expect(markup).not.toContain(text("settings.people.tailscale.serve.description"));
	expect(panel(settings)).not.toContain(text("settings.people.tailscale.serve.behindProxy"));
});

test("the status line says when Tailscale is still being looked for or is not running", () => {
	expect(panel(OFF, null)).toContain(text("settings.people.tailscale.checking"));
	expect(panel(OFF, { available: false })).toContain(text("settings.people.tailscale.notRunning"));
	expect(panel(OFF, { available: true })).toContain(
		text("settings.people.tailscale.runningUnnamed"),
	);
});

test("owner logins are a comma- or space-separated list of tailnet logins", () => {
	expect(parseTailnetLogins(" Me@Example.com,  me@github  me@example.com ")).toEqual([
		"me@example.com",
		"me@github",
	]);
	expect(parseTailnetLogins("")).toEqual([]);
	expect(parseTailnetLogins(`${"x".repeat(257)}`)).toBeNull();
});
