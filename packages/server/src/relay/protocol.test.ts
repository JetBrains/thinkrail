import { expect, test } from "bun:test";
import { decodeAssignment, decodeHello, encodeAssignment, encodeHello } from "./protocol";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

test("a host's hello names it and carries the token only while it pairs", () => {
	expect(decodeHello(encodeHello({ name: "Mac" }))).toEqual({ name: "Mac" });
	expect(decodeHello(encodeHello({ name: "Mac", token: "t" }))).toEqual({
		name: "Mac",
		token: "t",
	});
	expect(decodeHello(bytes({ name: "\u0000" }))).toEqual({ name: "Host" });
	expect(decodeHello(bytes({ name: "Mac", token: "" }))).toBeNull();
	expect(decodeHello(bytes({ name: "Mac", token: "x".repeat(300) }))).toBeNull();
	expect(decodeHello(undefined)).toBeNull();
});

test("an assignment round-trips and refuses anything but its URLs", () => {
	const assignment = {
		hostId: "abc",
		browserUrl: "https://203.0.113.5:8443",
		clientUrl: "wss://203.0.113.5/c/abc",
	};
	expect(decodeAssignment(encodeAssignment(assignment))).toEqual(assignment);
	expect(decodeAssignment(bytes({ ...assignment, browserUrl: "javascript:alert(1)" }))).toBeNull();
	expect(decodeAssignment(bytes({ ...assignment, clientUrl: "https://x" }))).toBeNull();
	for (const hidden of ["\u001b]0;title\u0007", "\u001b[2J", "\n", " ", "\u202e"]) {
		const browserUrl = `${assignment.browserUrl}/${hidden}x`;
		expect(decodeAssignment(bytes({ ...assignment, browserUrl }))).toBeNull();
		const clientUrl = `${assignment.clientUrl}${hidden}x`;
		expect(decodeAssignment(bytes({ ...assignment, clientUrl }))).toBeNull();
	}
	expect(decodeAssignment(bytes({ ...assignment, hostId: "" }))).toBeNull();
	expect(decodeAssignment(new Uint8Array([0xff]))).toBeNull();
});
