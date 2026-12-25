import { expect, test } from "bun:test";
import type { AccessWhoami } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { LockedPage } from "./AccessPages";

const WHO: AccessWhoami = {
	hostId: "abcdefghijklmnop",
	fingerprint: "0000 1111 2222 3333",
	hostName: "box",
	hostPublicKey: "k",
	channelPublicKey: "c",
	channelBinding: "b",
	protocolVersion: 150,
	publicUrls: [],
	principal: { kind: "anonymous", role: null },
};

test("a tailnet login waiting for the owner sees that instead of Locked, with its login", () => {
	const markup = renderToStaticMarkup(
		<LockedPage who={{ ...WHO, tailnet: { loginName: "olya@example.com", status: "pending" } }} />,
	);
	expect(markup).toContain('data-testid="access-tailnet-pending"');
	expect(markup).toContain("olya@example.com");
	const locked = renderToStaticMarkup(<LockedPage who={WHO} />);
	expect(locked).toContain('data-testid="access-locked"');
	expect(locked).toContain("thinkrail claim-link");
	expect(
		renderToStaticMarkup(
			<LockedPage who={{ ...WHO, tailnet: { loginName: "olya@example.com", status: "denied" } }} />,
		),
	).toContain('data-testid="access-tailnet-denied"');
});
