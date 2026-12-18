import { expect, test } from "bun:test";
import { localUrlParts } from "./localUrls";

const links = (text: string) =>
	localUrlParts(text)
		.filter((part) => part.href)
		.map(({ text, href }) => [text, href]);

test("only local URLs with a port become links, opened through localhost for a wildcard bind", () => {
	expect(
		links(
			[
				"  ➜  Local:   http://localhost:5173/",
				"  ➜  Network: http://192.168.1.5:5173/",
				"Listening on http://0.0.0.0:8080/api?x=1, ready.",
				"also https://127.0.0.1:8443 and http://[::]:3000/ and http://[::1]:4000/docs.",
				"see https://example.com:443/ or localhost:9000 or http://localhost/ or http://localhost:99999/",
				"http://localhost:3000abc and xhttp://localhost:1 and (http://LOCALHOST:7000/x)",
			].join("\n"),
		),
	).toEqual([
		["http://localhost:5173/", "http://localhost:5173/"],
		["http://0.0.0.0:8080/api?x=1", "http://localhost:8080/api?x=1"],
		["https://127.0.0.1:8443", "https://127.0.0.1:8443"],
		["http://[::]:3000/", "http://localhost:3000/"],
		["http://[::1]:4000/docs", "http://[::1]:4000/docs"],
		["http://LOCALHOST:7000/x", "http://LOCALHOST:7000/x"],
	]);
});

test("the parts reassemble the text exactly, so everything else stays plain text", () => {
	for (const text of [
		"",
		"no links here <script>x</script>",
		"http://localhost:5173/",
		"before http://localhost:1/. after http://127.0.0.1:2 end",
	]) {
		const parts = localUrlParts(text);
		expect(parts.map((part) => part.text).join("")).toBe(text);
		for (const part of parts)
			expect(text.slice(part.start, part.start + part.text.length)).toBe(part.text);
	}
	expect(localUrlParts("x http://localhost:1/. y")).toEqual([
		{ start: 0, text: "x " },
		{ start: 2, text: "http://localhost:1/", href: "http://localhost:1/" },
		{ start: 21, text: ". y" },
	]);
});
