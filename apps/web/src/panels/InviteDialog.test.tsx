import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LinkView } from "./InviteDialog";

const render = (link: string) =>
	renderToStaticMarkup(
		<LinkView created={{ link, expiresAt: Date.now() + 60_000, name: null }} onLeave={() => {}} />,
	);

test("a link on a plain http address warns the owner and offers Settings", () => {
	const markup = render("http://203.0.113.7:3000/join#k=token");
	expect(markup).toContain('data-testid="invite-plain-http"');
	expect(markup).toContain('data-testid="invite-local-settings"');
	expect(markup).not.toContain('data-testid="invite-local-only"');
});

test("a link on this computer says so, and an https link warns about nothing", () => {
	const local = render("http://127.0.0.1:3000/join#k=token");
	expect(local).toContain('data-testid="invite-local-only"');
	expect(local).not.toContain('data-testid="invite-plain-http"');
	const secure = render("https://host.example/join#k=token");
	expect(secure).not.toContain('data-testid="invite-plain-http"');
	expect(secure).not.toContain('data-testid="invite-local-only"');
});
