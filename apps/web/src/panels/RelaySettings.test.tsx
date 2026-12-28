import { expect, test } from "bun:test";
import type { AccessRelayLink } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { RelayPanel } from "./RelaySettings";

const URL = "wss://203.0.113.5#11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";

const panel = (relay: AccessRelayLink | undefined, unpairs = true) =>
	renderToStaticMarkup(
		<RelayPanel
			relay={relay}
			onLink={() => {}}
			onUnlink={() => {}}
			{...(unpairs ? { onUnpair: () => {} } : {})}
		/>,
	);

const rowIds = (markup: string) =>
	[...markup.matchAll(/data-setting-row="([^"]+)"/g)].map((match) => match[1]);

const disabled = (markup: string, testId: string) =>
	new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(markup)?.[0].includes('disabled=""');

test("without a relay the panel offers the URL and token form; Connect waits for a URL, Disconnect for a link", () => {
	const markup = panel(undefined);
	expect(markup).toContain('data-testid="access-relay-group"');
	expect(markup).toContain("Make reachable through my relay");
	expect(rowIds(markup)).toEqual(["relay-link", "relay-unlink", "relay-unpair"]);
	expect(disabled(markup, "access-relay-connect")).toBe(true);
	expect(disabled(markup, "access-relay-unlink")).toBe(true);
	expect(disabled(markup, "access-relay-unpair")).toBe(true);
});

test("a connected relay shows where browsers and installed apps reach the host, and Disconnect", () => {
	const markup = panel({
		url: URL,
		status: "connected",
		browserUrl: "https://203.0.113.5:8443",
		clientUrl: "wss://203.0.113.5/c/abcdefghijklmnop",
	});
	expect(markup).toContain("Reachable through the relay at https://203.0.113.5:8443");
	expect(markup).toContain("Installed apps connect at wss://203.0.113.5/c/abcdefghijklmnop");
	expect(markup).toContain('data-status="connected"');
	expect(rowIds(markup)).toEqual(["relay-status", "relay-link", "relay-unlink", "relay-unpair"]);
	expect(disabled(markup, "access-relay-unlink")).toBe(false);
	expect(disabled(markup, "access-relay-unpair")).toBe(false);
	expect(markup).toContain("Unpair from relay");
});

test("a refused link says why and keeps its URL in the form for a fresh token", () => {
	const markup = panel({ url: URL, status: "refused" });
	expect(markup).toContain("The relay refused this host");
	expect(rowIds(markup)).toEqual(["relay-status", "relay-link", "relay-unlink", "relay-unpair"]);
	expect(markup).toContain(`value="${URL}"`);
	expect(disabled(markup, "access-relay-unpair")).toBe(true);
});

test("a link another ThinkRail took over says so and offers to take it back", () => {
	const markup = panel({ url: URL, status: "replaced" });
	expect(markup).toContain("Another ThinkRail with the same data folder is using the relay now");
	expect(markup).toContain('data-testid="access-relay-take-back"');
	expect(panel({ url: URL, status: "connected" })).not.toContain("access-relay-take-back");
	expect(panel({ url: URL, status: "retrying" })).not.toContain("access-relay-take-back");
});

test("a host that cannot ask its relay to forget it offers no Unpair", () => {
	const markup = panel({ url: URL, status: "connected" }, false);
	expect(rowIds(markup)).toEqual(["relay-status", "relay-link", "relay-unlink"]);
	expect(markup).not.toContain("access-relay-unpair");
});
