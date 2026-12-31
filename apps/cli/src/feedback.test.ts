import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { feedbackCommand, runFeedback } from "./feedback";

let sent: string[];
let log: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
	sent = [];
	log = spyOn(console, "log").mockImplementation(() => {});
	error = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	log.mockRestore();
	error.mockRestore();
});

const run = (argv: string[], isTty = false) =>
	runFeedback(argv, "binary", {
		send: async (message) => {
			sent.push(message);
		},
		readStdin: async () => "from `stdin`",
		isTty,
	});

test("takes the message from arguments, else from stdin", async () => {
	expect(await run(["the", "diff is empty"])).toBe(0);
	expect(await run([])).toBe(0);
	expect(sent).toEqual(["the diff is empty", "from `stdin`"]);
});

test("help, unknown flags and an empty terminal call send nothing", async () => {
	expect(await run(["--help"])).toBe(0);
	expect(await run(["--mesage", "x"])).toBe(1);
	expect(await run([], true)).toBe(1);
	expect(sent).toEqual([]);
});

test("a failed send is reported with a non-zero exit", async () => {
	const code = await runFeedback(["x"], "binary", {
		send: async () => {
			throw new Error("Could not confirm");
		},
		readStdin: async () => "",
		isTty: false,
	});
	expect(code).toBe(1);
	expect(error).toHaveBeenCalledWith("Could not confirm");
	expect(log).not.toHaveBeenCalled();
});

test("only a keyed binary advertises its own quoted path", () => {
	expect(feedbackCommand("binary", "/it's here/thinkrail", "key")).toBe(
		`'/it'\\''s here/thinkrail' feedback`,
	);
	expect(feedbackCommand("source", "/usr/bin/bun", "key")).toBeUndefined();
	expect(feedbackCommand("binary", "/opt/thinkrail", "")).toBeUndefined();
});
