import { expect, test } from "bun:test";
import type { AccessRelayLink } from "@thinkrail/contracts";
import { relayReporter } from "./relayReport";

const QUIET_MS = 30;
const URL_TEXT = "wss://relay.example.com:8443#relay-key";
const CANNOT_REACH =
	"Cannot reach the relay at relay.example.com:8443. Trying again until it answers; check the address, the port and the firewall.";
const THROUGH = "through the relay → https://relay.example.com:8444";

function reporter() {
	const lines: string[] = [];
	const report = relayReporter({
		log: (line) => lines.push(line),
		error: (line) => lines.push(line),
		claimText: async () => null,
		unreachableAfterMs: QUIET_MS,
	});
	const status = (next: AccessRelayLink["status"]): void =>
		report({
			url: URL_TEXT,
			status: next,
			...(next === "connected" ? { browserUrl: "https://relay.example.com:8444" } : {}),
		});
	return { lines, report, status };
}

const quietTimePasses = () => Bun.sleep(QUIET_MS * 3);

test("a relay out of reach is named once, however often the host tries, and once more when it is back", async () => {
	const { lines, status } = reporter();
	status("connecting");
	for (let attempt = 0; attempt < 5; attempt += 1) status("retrying");
	await quietTimePasses();
	for (let attempt = 0; attempt < 5; attempt += 1) status("retrying");
	await quietTimePasses();
	expect(lines).toEqual([CANNOT_REACH]);
	status("connected");
	expect(lines).toEqual([CANNOT_REACH, THROUGH]);
	status("retrying");
	await quietTimePasses();
	status("connected");
	status("connected");
	expect(lines).toEqual([CANNOT_REACH, THROUGH, CANNOT_REACH, "Connected to the relay again."]);
});

test("a short drop, and a relay this host stopped using, say nothing", async () => {
	const { lines, report, status } = reporter();
	status("connected");
	status("retrying");
	status("connected");
	status("retrying");
	report(null);
	await quietTimePasses();
	expect(lines).toEqual([THROUGH]);
});

test("a new address for installed clients is told, also when the browser's stays", () => {
	const { lines, report, status } = reporter();
	const connected = (clientUrl: string): void =>
		report({
			url: URL_TEXT,
			status: "connected",
			browserUrl: "https://relay.example.com:8444",
			clientUrl,
		});
	connected("wss://relay.example.com:8443/c/host");
	status("refused");
	connected("wss://relay.example.com:9443/c/host");
	expect(lines.slice(-2)).toEqual([
		THROUGH,
		"installed clients → wss://relay.example.com:9443/c/host",
	]);
});

test("a refusal says what to do", () => {
	const { lines, status } = reporter();
	status("connecting");
	status("refused");
	expect(lines).toHaveLength(1);
	expect(lines[0]).toStartWith("The relay refused this host");
});

test("no control character of a relay's addresses reaches the terminal", async () => {
	const lines: string[] = [];
	const report = relayReporter({
		log: (line) => lines.push(line),
		error: (line) => lines.push(line),
		claimText: async (origin) => `claim → ${origin}`,
	});
	report({
		url: URL_TEXT,
		status: "connected",
		browserUrl: "https://relay.example.com/\u001b]0;title\u0007\u001b[2J",
		clientUrl: "wss://relay.example.com/\u001b[2J",
	});
	await Bun.sleep(0);
	expect(lines).toHaveLength(3);
	for (const line of lines) expect(line).not.toMatch(/\p{Cc}/u);
});
