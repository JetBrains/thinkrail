import { expect, test } from "bun:test";
import { renderQr } from "./qr";

test("renders a non-empty multi-line terminal QR for a claim link", async () => {
	const out = await renderQr("https://203.0.113.7/claim#k=bS1hLXRva2VuLWZvci1hLWNsYWltLWxpbms");
	expect(out.length).toBeGreaterThan(0);
	expect(out.split("\n").length).toBeGreaterThan(5);
});
