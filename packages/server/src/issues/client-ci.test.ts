import { expect, test } from "bun:test";
import { createGitLabClient, type GitLabClientOptions } from "./client";

const sha = "a".repeat(40);
const token = "ci-fixture+secret";
const mr = {
	id: 90,
	iid: 8,
	web_url: "https://gitlab.example/group/repo/-/merge_requests/8",
	state: "opened",
	source_branch: "feature",
	target_branch: "main",
	sha,
	merge_status: "can_be_merged",
	source_project_id: 42,
	target_project_id: 42,
	head_pipeline: { id: 4, sha, status: "failed" },
};
const job = {
	id: 12,
	name: "lint",
	stage: "check",
	status: "failed",
	failure_reason: "script_failure",
	pipeline: { id: 4, sha },
	commit: { id: sha },
};
function fixture(
	extra: Partial<GitLabClientOptions> = {},
	jobs: unknown[] = [job],
	trace = "Biome: lint failed",
) {
	const calls: string[] = [];
	const api = createGitLabClient({
		instanceUrl: "https://gitlab.example",
		project: 42,
		token,
		fetch: async (url, init) => {
			calls.push(url);
			expect(init.method ?? "GET").toBe("GET");
			if (url.includes("/pipelines/4/jobs?")) return Response.json(jobs);
			if (url.endsWith("/jobs/12/trace")) return new Response(trace);
			if (url.endsWith("/merge_requests/8")) return Response.json(mr);
			throw new Error("unexpected endpoint");
		},
		...extra,
	});
	return { api, calls };
}
function read(api: ReturnType<typeof createGitLabClient>) {
	if (!api.mergeRequestFailures) throw new Error("missing CI failure read capability");
	return api.mergeRequestFailures(8, sha);
}

test("failed CI inspection reads jobs and plain-text traces for the exact head pipeline", async () => {
	const { api, calls } = fixture();
	expect(await read(api)).toMatchObject({
		pipelineId: 4,
		sha,
		omittedJobs: 0,
		jobs: [
			{
				id: 12,
				name: "lint",
				stage: "check",
				failureReason: "script_failure",
				trace: { status: "available", text: "Biome: lint failed", truncated: false },
			},
		],
	});
	expect(calls.some((url) => url.includes("scope%5B%5D=failed"))).toBe(true);
	expect(calls.filter((url) => url.endsWith("/merge_requests/8"))).toHaveLength(2);
});

test.each([token, encodeURIComponent(token), "x".repeat(900)])(
	"unavailable traces preserve job identity without exposing private responses",
	async (trace) => {
		const { api } = fixture({ maxBytes: 800 }, [job], trace);
		const result = await read(api);
		expect(result.jobs[0]?.trace).toEqual({ status: "unavailable" });
		expect(JSON.stringify(result)).not.toContain(token);
	},
);

test("large bounded traces return an explicit tail", async () => {
	const { api } = fixture({}, [job], `${"x".repeat(20000)}\nfinal failure`);
	const result = await read(api);
	expect(result.jobs[0]?.trace).toMatchObject({ status: "available", truncated: true });
	const trace = result.jobs[0]?.trace;
	if (trace?.status !== "available") throw new Error("missing trace");
	expect(trace.text.length).toBeLessThanOrEqual(16000);
	expect(trace.text.endsWith("final failure")).toBe(true);
});

test.each([{ pipeline: { id: 5, sha } }, { commit: { id: "b".repeat(40) } }])(
	"foreign pipeline or commit jobs are rejected",
	async (change) => {
		const { api, calls } = fixture({}, [{ ...job, ...change }]);
		await expect(read(api)).rejects.toHaveProperty("code", "RESOURCE_UNAVAILABLE");
		expect(calls.some((url) => url.endsWith("/trace"))).toBe(false);
	},
);

test("a changed MR head after log reads invalidates diagnostics", async () => {
	let reads = 0;
	const { api } = fixture({
		fetch: async (url) => {
			if (url.endsWith("/merge_requests/8"))
				return Response.json(++reads === 1 ? mr : { ...mr, sha: "b".repeat(40) });
			if (url.includes("/jobs?")) return Response.json([job]);
			return new Response("failure");
		},
	});
	await expect(read(api)).rejects.toHaveProperty("code", "RESOURCE_UNAVAILABLE");
});

test("failed jobs paginate completely while trace output is capped with an omission count", async () => {
	let traces = 0;
	const { api } = fixture({
		fetch: async (url) => {
			if (url.endsWith("/merge_requests/8")) return Response.json(mr);
			if (url.includes("/jobs?")) {
				const page = Number(new URL(url).searchParams.get("page"));
				return Response.json(
					Array.from({ length: 6 }, (_, index) => ({ ...job, id: page * 100 + index })),
					{ headers: { "x-next-page": page === 1 ? "2" : "" } },
				);
			}
			traces++;
			return new Response("lint failed");
		},
	});
	const result = await read(api);
	expect(result.jobs).toHaveLength(10);
	expect(result.omittedJobs).toBe(2);
	expect(traces).toBe(10);
});

test("an incomplete job list fails rather than returning partial diagnostics", async () => {
	const { api } = fixture({
		maxPages: 1,
		fetch: async (url) =>
			url.endsWith("/merge_requests/8")
				? Response.json(mr)
				: Response.json([job], { headers: { "x-next-page": "2" } }),
	});
	await expect(read(api)).rejects.toHaveProperty("code", "RESOURCE_UNAVAILABLE");
});

test.each([403, 404])(
	"HTTP %s trace failures preserve the failed job without leaking response bodies",
	async (status) => {
		const { api } = fixture({
			fetch: async (url) => {
				if (url.endsWith("/merge_requests/8")) return Response.json(mr);
				if (url.includes("/jobs?")) return Response.json([job]);
				return new Response(token, { status });
			},
		});
		expect((await read(api)).jobs[0]?.trace).toEqual({ status: "unavailable" });
	},
);

test("plain-text trace reads remain bounded when the body stalls", async () => {
	let aborted = false;
	const { api } = fixture({
		timeoutMs: 25,
		fetch: async (url, init) => {
			if (url.endsWith("/merge_requests/8")) return Response.json(mr);
			if (url.includes("/jobs?")) return Response.json([job]);
			init.signal?.addEventListener("abort", () => {
				aborted = true;
			});
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("partial"));
					},
				}),
			);
		},
	});
	await expect(read(api)).rejects.toHaveProperty("code", "RESOURCE_UNAVAILABLE");
	expect(aborted).toBe(true);
});
