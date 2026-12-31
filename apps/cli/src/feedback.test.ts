import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { feedbackCommand, readMessage, runFeedback } from "./feedback";

let sent: string[];
let stdinReads: number;
let log: ReturnType<typeof spyOn>;
let error: ReturnType<typeof spyOn>;

beforeEach(() => {
	sent = [];
	stdinReads = 0;
	log = spyOn(console, "log").mockImplementation(() => {});
	error = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	log.mockRestore();
	error.mockRestore();
});

const run = (argv: string[]) =>
	runFeedback(argv, "binary", {
		send: async (message) => {
			sent.push(message);
		},
		readStdin: async () => {
			stdinReads += 1;
			return "from `stdin`";
		},
	});

test("takes the message from arguments, or from stdin when asked", async () => {
	expect(await run(["the", "diff is empty"])).toBe(0);
	expect(await run(["--", "--no-open", "opens a browser"])).toBe(0);
	expect(stdinReads).toBe(0);
	expect(await run(["--stdin"])).toBe(0);
	expect(sent).toEqual(["the diff is empty", "--no-open opens a browser", "from `stdin`"]);
});

test("help, unknown flags and a bare call send nothing and leave stdin alone", async () => {
	expect(await run(["--help"])).toBe(0);
	expect(await run(["--mesage", "x"])).toBe(1);
	expect(await run(["--stdin", "x"])).toBe(1);
	expect(await run(["--"])).toBe(1);
	expect(await run([])).toBe(1);
	expect(sent).toEqual([]);
	expect(stdinReads).toBe(0);
});

test("a failed send is reported with a non-zero exit", async () => {
	const code = await runFeedback(["x"], "binary", {
		send: async () => {
			throw new Error("Could not confirm");
		},
		readStdin: async () => "",
	});
	expect(code).toBe(1);
	expect(error).toHaveBeenCalledWith("Could not confirm");
	expect(log).not.toHaveBeenCalled();
});

test("stdin is read whole, and an endless one is refused early", async () => {
	const bytes = new TextEncoder().encode("né");
	async function* split() {
		yield bytes.slice(0, 2);
		yield bytes.slice(2);
	}
	expect(await readMessage(split())).toBe("né");
	let reads = 0;
	async function* endless() {
		for (;;) {
			reads += 1;
			yield new Uint8Array(16 * 1024);
		}
	}
	await expect(readMessage(endless())).rejects.toThrow("too long");
	expect(reads).toBe(5);
});

test("only a binary offers its own quoted path, run away from the project's .env", () => {
	expect(feedbackCommand("binary", "/it's here/thinkrail")).toBe(
		`cd / && '/it'\\''s here/thinkrail' feedback --stdin`,
	);
	expect(feedbackCommand("source", "/usr/bin/bun")).toBeUndefined();
});
