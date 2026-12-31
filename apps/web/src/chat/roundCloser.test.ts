import { describe, expect, test } from "bun:test";
import { insertRoundCloser, settledRunSlice } from "./roundCloser";
import type { ChatTurn } from "./types";

const closer: ChatTurn = { kind: "system", id: "closer", text: "done" };

function command(
	id: string,
	status: "completed" | "stopped",
	delivery?: "wake" | "run" | "appended",
): ChatTurn {
	return {
		kind: "backgroundCommandCompletion",
		id,
		timestamp: 1,
		details: {
			id,
			sessionId: "s",
			name: "job",
			status,
			startedAt: 0,
			finishedAt: 1,
			output: { text: "", truncated: false },
			...(delivery ? { delivery } : {}),
		},
	};
}

describe("insertRoundCloser", () => {
	test("the closer goes before results that no one answers and after results the agent answered", () => {
		const ids = (turns: ChatTurn[]) => insertRoundCloser(turns, closer).map((turn) => turn.id);
		expect(ids([command("appended", "completed", "appended")])).toEqual(["closer", "appended"]);
		expect(ids([command("run", "completed", "run")])).toEqual(["run", "closer"]);
		expect(ids([command("wake", "stopped", "wake")])).toEqual(["wake", "closer"]);
		expect(ids([command("legacy-stop", "stopped")])).toEqual(["closer", "legacy-stop"]);
		expect(ids([command("legacy-done", "completed")])).toEqual(["legacy-done", "closer"]);

		const notice: ChatTurn = { kind: "system", id: "notice", text: "saved", label: "my-ext" };
		const stopped = command("stopped", "stopped");
		expect(ids([stopped, notice])).toEqual(["closer", "stopped", "notice"]);
		expect(ids([notice, stopped])).toEqual(["notice", "closer", "stopped"]);
		expect(ids([notice])).toEqual(["notice", "closer"]);
	});
});

test("a settled-run snapshot keeps the run from the previous reply to its closer, indices rebased", () => {
	const reply = (id: string, timestamp: number) =>
		({
			kind: "assistant",
			id,
			streaming: false,
			message: { role: "assistant", content: [], timestamp },
		}) as unknown as ChatTurn;
	const user = (id: string) =>
		({ kind: "user", id, message: { role: "user", content: "go", timestamp: 0 } }) as ChatTurn;
	const ended = (id: string) => ({ kind: "system", id, endedAt: 1 }) as ChatTurn;
	const turns = [
		user("u0"),
		reply("a0", 10),
		ended("s0"),
		user("u1"),
		reply("a1", 20),
		ended("s1"),
	];
	const slice = settledRunSlice(turns, 5, 3);
	expect(slice.turns.map((turn) => turn.id)).toEqual(["a0", "s0", "u1", "a1", "s1"]);
	expect(slice).toMatchObject({ end: 4, from: 2 });
	expect(settledRunSlice([user("u0"), reply("a0", 10), ended("s0")], 2, 0)).toMatchObject({
		end: 2,
		from: 0,
	});
	expect(settledRunSlice(turns, 5, 99)).toMatchObject({ from: 1, end: 1 });
	const unknown = settledRunSlice(turns, 5, null);
	expect(unknown.turns.map((turn) => turn.id)).toEqual(["a0", "s0", "u1", "a1", "s1"]);
	expect(unknown).toMatchObject({ end: 4, from: 2 });
});
