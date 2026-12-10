import { expect, test } from "bun:test";
import { createTailscaleDetector, DETECT_TTL_MS } from "./detect";
import type { TailscaleStatus } from "./localApi";

const RUNNING: TailscaleStatus = {
	selfDnsName: "box.example-tailnet.ts.net",
	tailnet: "olya@example.com",
	magicDnsSuffix: "example-tailnet.ts.net",
	backendState: "Running",
};

function fixture(answers: (TailscaleStatus | null)[]) {
	let clock = 0;
	let calls = 0;
	const detect = createTailscaleDetector({
		localApi: { status: async () => answers[calls++] ?? null },
		now: () => clock,
	});
	return {
		detect,
		calls: () => calls,
		advance: (ms: number) => {
			clock += ms;
		},
	};
}

test("reports a running tailscaled with its name and tailnet", async () => {
	const { detect } = fixture([RUNNING]);
	expect(await detect()).toEqual({
		available: true,
		selfDnsName: "box.example-tailnet.ts.net",
		tailnet: "olya@example.com",
	});
});

test("is unavailable when LocalAPI is absent or the node is not logged in", async () => {
	const { detect, advance } = fixture([
		null,
		{ ...RUNNING, backendState: "NeedsLogin", selfDnsName: "", tailnet: "" },
	]);
	expect(await detect()).toEqual({ available: false });
	advance(DETECT_TTL_MS);
	expect(await detect()).toEqual({ available: false });
});

test("asks LocalAPI at most once per 30 s, sharing an in-flight probe", async () => {
	const { detect, calls, advance } = fixture([RUNNING, null]);
	const [first, second] = await Promise.all([detect(), detect()]);
	expect(first).toBe(second);
	advance(DETECT_TTL_MS - 1);
	expect((await detect()).available).toBe(true);
	expect(calls()).toBe(1);
	advance(1);
	expect((await detect()).available).toBe(false);
	expect(calls()).toBe(2);
});
