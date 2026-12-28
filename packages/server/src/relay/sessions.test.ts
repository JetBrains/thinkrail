import { expect, test } from "bun:test";
import { KnownSessions } from "./sessions";

test("a session is known for the host that answered it as signed in, until that host says otherwise", () => {
	const sessions = new KnownSessions();
	expect(sessions.has("a", "tr_owner_1=x")).toBe(false);
	sessions.answered("a", "tr_owner_1=x", true);
	expect(sessions.has("a", "tr_owner_1=x")).toBe(true);
	expect(sessions.has("b", "tr_owner_1=x")).toBe(false);
	expect(sessions.has("a", "tr_owner_1=y")).toBe(false);
	sessions.answered("a", "tr_owner_1=x", false);
	expect(sessions.has("a", "tr_owner_1=x")).toBe(false);
	sessions.answered("a", "", true);
	expect(sessions.has("a", "")).toBe(false);
});

test("a host cannot push another host's sessions out", () => {
	const sessions = new KnownSessions();
	sessions.answered("good", "tr_session_1=x", true);
	for (let index = 0; index < 5000; index += 1) {
		sessions.answered("bad", `tr_session_2=${index}`, true);
	}
	expect(sessions.has("good", "tr_session_1=x")).toBe(true);
	expect(sessions.has("bad", "tr_session_2=0")).toBe(false);
	expect(sessions.has("bad", "tr_session_2=4999")).toBe(true);
});
