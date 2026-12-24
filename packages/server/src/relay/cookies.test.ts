import { expect, test } from "bun:test";
import { belongsToHost, cookiesForHost, credentialsOf } from "./cookies";

test("a host gets its own port's credentials and the browser's other cookies, no other host's credentials", () => {
	const header = "theme=dark; tr_owner_8444=a; tr_session_8445=b;tr_owner_8445=c; tr_entry_5000=d";
	expect(cookiesForHost(header, 8445)).toBe("theme=dark; tr_session_8445=b; tr_owner_8445=c");
	expect(cookiesForHost("tr_owner_8444=a", 8445)).toBe("");
	expect(cookiesForHost("", 8445)).toBe("");
	expect(credentialsOf(cookiesForHost(header, 8445))).toBe("tr_session_8445=b; tr_owner_8445=c");
	expect(credentialsOf("theme=dark")).toBe("");
});

test("a host may set its own credentials and ordinary cookies only, however the name is written", () => {
	expect(belongsToHost("tr_owner_8445=x; HttpOnly; Path=/", 8445)).toBe(true);
	expect(belongsToHost("theme=dark; Path=/", 8445)).toBe(true);
	for (const foreign of [
		"tr_owner_8444=x; Path=/",
		"  tr_session_8444 =x",
		"=tr_owner_8444=x; Path=/",
		"TR_owner_8444=x",
		"tr_gateway_session=x",
	]) {
		expect(belongsToHost(foreign, 8445)).toBe(false);
	}
});
