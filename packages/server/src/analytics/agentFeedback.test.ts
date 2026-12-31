import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SURVEY_OPEN_TEXT_LIMIT } from "@thinkrail/contracts";
import { ensureInstallation } from "../persistence";
import { type AgentFeedback, sendAgentFeedback } from "./agentFeedback";

let directory: string;
let previousDataDir: string | undefined;
let requests: { url: string; body: unknown }[];

beforeEach(() => {
	previousDataDir = process.env.THINKRAIL_DATA_DIR;
	directory = mkdtempSync(join(tmpdir(), "thinkrail-agent-feedback-"));
	process.env.THINKRAIL_DATA_DIR = directory;
	requests = [];
});

afterEach(() => {
	if (previousDataDir === undefined) delete process.env.THINKRAIL_DATA_DIR;
	else process.env.THINKRAIL_DATA_DIR = previousDataDir;
	rmSync(directory, { recursive: true, force: true });
});

const respond = (status: number): typeof fetch =>
	(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
		requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
		return new Response("{}", { status });
	}) as typeof fetch;

const send = (overrides: Partial<AgentFeedback> = {}) =>
	sendAgentFeedback({
		message: "  spec_search returned nothing\n",
		posthogApiKey: "phc_test",
		appVersion: "1.2.3",
		channel: "stable",
		build: "binary",
		env: {},
		fetchImpl: respond(200),
		...overrides,
	});

test("sends the message personless to the team only, even with additional analytics off", async () => {
	await send({
		env: { THINKRAIL_NO_ANALYTICS: "1", THINKRAIL_POSTHOG_HOST: "https://other.example" },
	});
	expect(requests).toEqual([
		{
			url: "https://eu.i.posthog.com/i/v0/e/",
			body: {
				api_key: "phc_test",
				event: "agent_feedback_sent",
				distinct_id: ensureInstallation().id,
				properties: {
					message: "spec_search returned nothing",
					app_version: "1.2.3",
					channel: "stable",
					os: expect.any(String),
					arch: process.arch,
					build: "binary",
					$process_person_profile: false,
					$geoip_disable: true,
				},
			},
		},
	]);
});

test("refuses without a request when there is nothing to send or nowhere to send it", async () => {
	await expect(send({ message: " \n" })).rejects.toThrow("empty");
	await expect(send({ message: "x".repeat(SURVEY_OPEN_TEXT_LIMIT + 1) })).rejects.toThrow("limit");
	await expect(send({ posthogApiKey: "" })).rejects.toThrow("Nothing was sent");
	await expect(send({ env: { CI: "1" } })).rejects.toThrow("Nothing was sent");
	expect(requests).toEqual([]);
});

test("a rejected or failed delivery is an error", async () => {
	await expect(send({ fetchImpl: respond(503) })).rejects.toThrow("Could not confirm");
	const offline = (async () => {
		throw new TypeError("offline");
	}) as unknown as typeof fetch;
	await expect(send({ fetchImpl: offline })).rejects.toThrow("Could not confirm");
});
