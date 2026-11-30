import { expect, test } from "bun:test";
import { createIssueStageActions, type StagePayload } from "./issueStageActions";

function fixture() {
	let issue = {
		iid: 38,
		title: "Confirm",
		description: "Original",
		state: "opened" as "opened" | "closed",
		labels: ["team", "workflow::backlog"],
		updatedAt: "1",
		closedAt: null as string | null,
	};
	const notes: { id: number; body: string; createdAt: string }[] = [];
	const writes: unknown[] = [];
	const prepared = new Map<string, { digest: string; payload: unknown }>();
	const completed = new Map<string, unknown>();
	let answered = false;
	let dirty = false;
	let intents = 0;
	let sha = "a".repeat(40);
	let afterWrite: ((kind: "note" | "labels") => void) | undefined;
	const binding = {
		sessionId: "session",
		projectId: "local",
		workspaceId: "workspace",
		reference: {
			provider: "github" as const,
			instanceUrl: "https://github.com",
			projectId: "123",
			number: 38,
		},
		stage: "design" as "design" | "implementation",
		locale: "en",
	};
	const remote = {
		issue: async () => structuredClone(issue),
		notes: async () => notes,
		addNote: async (_iid: number, body: string) => {
			writes.push(body);
			const note = { id: notes.length + 1, body, createdAt: "2026-11-11T00:00:00Z" };
			notes.push(note);
			afterWrite?.("note");
			return note;
		},
		updateIssue: async (_iid: number, input: { labels?: string[] }) => {
			writes.push(input);
			issue = { ...issue, labels: input.labels ?? issue.labels };
			afterWrite?.("labels");
			return issue;
		},
	};
	const actions = createIssueStageActions({
		binding: async () => binding,
		access: async () => ({ remote, guard: () => {} }),
		repositories: async () => [
			{
				projectId: "local",
				workspaceId: "workspace",
				name: "Repo",
				path: "/repo",
				role: "primary" as const,
			},
		],
		checkout: async () => ({ sha, branch: "feature", dirty }),
		verifyAnswer: async () => {
			if (!answered) throw new Error("missing answer");
		},
		journal: {
			prepare: async (_sid: string, op: string, payload: unknown) => {
				const entry = { digest: JSON.stringify(payload), payload };
				prepared.set(op, entry);
				return entry;
			},
			get: async (_sid: string, op: string) => prepared.get(op) ?? null,
			execute: async (
				_sid: string,
				op: string,
				_digest: string,
				_call: string,
				run: () => Promise<unknown>,
				preflight?: () => Promise<void>,
			) => {
				if (completed.has(op)) return completed.get(op);
				await preflight?.();
				intents++;
				const result = await run();
				completed.set(op, result);
				return result;
			},
			listCompleted: async () =>
				[...completed].map(([operationId, result]) => ({
					sessionId: "session",
					operationId,
					payload: prepared.get(operationId)?.payload,
					result,
				})),
		},
	});
	return {
		actions,
		get intents() {
			return intents;
		},
		setDirty: (value: boolean) => {
			dirty = value;
		},
		close: () => {
			issue = { ...issue, state: "closed", closedAt: "2026-11-29T14:00:00Z" };
		},
		reopen: () => {
			issue = { ...issue, state: "opened", closedAt: null };
		},
		prepared,
		afterWrite: (callback: (kind: "note" | "labels") => void) => {
			afterWrite = callback;
		},
		get issue() {
			return issue;
		},
		writes,
		notes,
		binding,
		approve: () => {
			answered = true;
		},
		changeIssue: () => {
			issue = { ...issue, title: "Changed title", updatedAt: "2" };
		},
		bumpIssueTimestamp: () => {
			issue = { ...issue, updatedAt: "2" };
		},
		changeSha: () => {
			sha = "b".repeat(40);
		},
		setLabels: (labels: string[]) => {
			issue = { ...issue, labels };
		},
		recordMergeReceipt: () => {
			prepared.set("merge", {
				digest: "merge-digest",
				payload: { stage: "merge-mr", reference: binding.reference },
			});
			completed.set("merge", {
				stage: "merge-mr",
				mergeCommitSha: "c".repeat(40),
				targetSha: "d".repeat(40),
			});
		},
		recordCloseReceipt: (reference = binding.reference, result: Record<string, unknown> = {}) => {
			prepared.set("close", {
				digest: "close-digest",
				payload: { stage: "close-issue", reference },
			});
			completed.set("close", {
				stage: "close-issue",
				issue: reference,
				state: "closed",
				closedAt: issue.closedAt,
				...result,
			});
		},
		recordDesignReceipt: () => {
			prepared.set("design", {
				digest: "design-digest",
				payload: {
					stage: "design",
					reference: binding.reference,
					report: "Design handoff",
				},
			});
			completed.set("design", { stage: "design", noteId: 1, digest: "design-digest" });
		},
	};
}

test("one implementation session reports design, implementation and revised design without rebinding", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.approve();
	for (const [operationId, workflowTarget, stage] of [
		["initial-design", "workflow::in-progress", "design"],
		["first-build", "workflow::in-review", "implementation"],
		["revised-design", "workflow::in-progress", "design"],
		["revised-build", "workflow::in-review", "implementation"],
	] as const) {
		await f.actions.prepare("session", {
			operationId,
			report: operationId,
			workflowTarget,
			normalizeWorkflowLabel: true,
		});
		const result = await f.actions.execute("session", operationId, "answer");
		expect(result).toMatchObject({ stage, workflowTarget });
		expect(f.binding.stage).toBe("implementation");
		expect(f.issue).toMatchObject({ labels: ["team", workflowTarget] });
		const writes = f.writes.length;
		const payload = f.prepared.get(operationId)?.payload as StagePayload;
		expect(payload.sessionStage).toBe("implementation");
		expect(payload.commits).toHaveLength(stage === "design" ? 0 : 1);
		await f.actions.observe("session", payload);
		expect(f.writes.length).toBe(writes);
	}
});

test("design reports in an implementation session retain snapshot and session checks", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	await f.actions.prepare("session", {
		operationId: "design-in-session",
		report: "Design",
		workflowTarget: "workflow::in-progress",
	});
	f.approve();
	f.changeIssue();
	await expect(f.actions.execute("session", "design-in-session", "answer")).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("legacy design sessions cannot publish implementation or completion reports", async () => {
	const f = fixture();
	for (const workflowTarget of ["workflow::in-review", "workflow::done"] as const)
		await expect(
			f.actions.prepare("session", {
				operationId: "wrong-stage",
				report: "Report",
				workflowTarget,
			}),
		).rejects.toThrow("workflow-target-invalid-for-stage");
	expect(f.writes).toEqual([]);
});

test("a design report freezes its implementation binding for execution and recovery", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	await f.actions.prepare("session", {
		operationId: "design-bound",
		report: "Design",
		workflowTarget: "workflow::in-progress",
	});
	const payload = f.prepared.get("design-bound")?.payload as StagePayload;
	f.approve();
	f.binding.stage = "design";
	await expect(f.actions.execute("session", "design-bound", "answer")).rejects.toThrow();
	await expect(f.actions.observe("session", payload)).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("stage recovery observes a unique report and labels without writing again", async () => {
	const f = fixture();
	await f.actions.prepare("session", { operationId: "design", report: "Full design" });
	f.approve();
	await f.actions.execute("session", "design", "answer");
	const payload = {
		sessionId: "session",
		reference: f.binding.reference,
		stage: "design" as const,
		workflowTarget: "workflow::in-progress" as const,
		normalizeWorkflowLabel: false,
		operationId: "design",
		report: "Full design",
		issueRevision: "ignored-for-observation",
		designOperationId: null,
		commits: [],
	};
	const before = f.writes.length;
	expect(await f.actions.observe("session", payload)).toMatchObject({
		result: { stage: "design", noteId: 1 },
	});
	expect(f.writes).toHaveLength(before);
	f.notes.push({ id: 2, body: "Full design", createdAt: "later" });
	await expect(f.actions.observe("session", payload)).rejects.toThrow("ambiguous-or-missing");
});

test("design requires a real answer before publishing exact report and preserving unrelated labels", async () => {
	const f = fixture();
	const prepared = await f.actions.prepare("session", {
		operationId: "design",
		report: "Full design",
	});
	expect(prepared.questions.questions[0]?.options).toEqual([
		{ label: "Looks right", description: expect.any(String) },
	]);
	await expect(f.actions.execute("session", "design", "answer")).rejects.toThrow();
	expect(f.writes).toEqual([]);
	f.approve();
	const result = await f.actions.execute("session", "design", "answer");
	expect(result).toMatchObject({ stage: "design", noteId: 1 });
	expect(f.notes[0]?.body).toContain("Full design");
	expect(f.writes[1]).toEqual({ labels: ["team", "workflow::in-progress"] });
});

test("comment-only Issue timestamp changes do not invalidate a confirmed stage card", async () => {
	const f = fixture();
	await f.actions.prepare("session", { operationId: "design", report: "Full design" });
	f.approve();
	f.bumpIssueTimestamp();
	expect(await f.actions.execute("session", "design", "answer")).toMatchObject({ stage: "design" });
	expect(f.writes).toHaveLength(2);
});

test("changed Issue snapshot invalidates the card before writes", async () => {
	const f = fixture();
	await f.actions.prepare("session", { operationId: "design", report: "Full design" });
	f.approve();
	f.changeIssue();
	await expect(f.actions.execute("session", "design", "answer")).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("implementation binds the confirmed design and every observed repository commit", async () => {
	const f = fixture();
	await f.actions.prepare("session", { operationId: "design", report: "Full design" });
	f.approve();
	await f.actions.execute("session", "design", "answer");
	f.binding.stage = "implementation";
	const prepared = await f.actions.prepare("session", {
		operationId: "implementation",
		report: "Implementation report",
	});
	expect(prepared.questions.questions[0]?.preview).toContain("a".repeat(40));
	f.changeSha();
	await expect(f.actions.execute("session", "implementation", "answer2")).rejects.toThrow();
	expect(f.writes).toHaveLength(2);
});

test("stage transition rejects an invalid source workflow label before publishing", async () => {
	const f = fixture();
	f.setLabels(["workflow::in-review"]);
	await expect(
		f.actions.prepare("session", { operationId: "design", report: "Full design" }),
	).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("label normalization ignores only an incorrect or missing source workflow label", async () => {
	const f = fixture();
	f.setLabels(["team", "workflow::done", "workflow::backlog"]);
	const prepared = await f.actions.prepare("session", {
		operationId: "design-normalize",
		report: "Design handoff",
		normalizeWorkflowLabel: true,
	});
	expect(prepared.questions.questions[0]?.preview).not.toContain("Workflow label");
	f.approve();
	await f.actions.execute("session", "design-normalize", "answer");
	expect(f.issue.labels).toEqual(["team", "workflow::in-progress"]);

	f.binding.stage = "implementation";
	const implementation = await f.actions.prepare("session", {
		operationId: "implementation-normalize",
		report: "Implementation complete",
		normalizeWorkflowLabel: true,
	});
	expect(implementation.questions.questions[0]?.preview).not.toContain("Workflow label");
});

test("label normalization does not bypass unrelated stage checks", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.recordDesignReceipt();
	f.setLabels(["team", "workflow::in-progress"]);
	f.setDirty(true);
	await expect(
		f.actions.prepare("session", {
			operationId: "dirty-normalize",
			report: "Implementation",
			normalizeWorkflowLabel: true,
		}),
	).rejects.toThrow("Checkout is dirty");
	const g = fixture();
	g.binding.stage = "implementation";
	await expect(
		g.actions.prepare("session", {
			operationId: "missing-design",
			report: "Implementation",
			normalizeWorkflowLabel: true,
		}),
	).rejects.toThrow("No completed design receipt");
});

test("done transition needs completion evidence but no open issue or clean checkout", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.setLabels(["team"]);
	await expect(
		f.actions.prepare("session", {
			operationId: "done-without-merge",
			report: "Merged",
			workflowTarget: "workflow::done",
			normalizeWorkflowLabel: true,
		}),
	).rejects.toThrow("verified-completion-required-for-done");
	f.recordMergeReceipt();
	f.close();
	f.setDirty(true);
	const prepared = await f.actions.prepare("session", {
		operationId: "done",
		report: "Merged",
		workflowTarget: "workflow::done",
		normalizeWorkflowLabel: true,
	});
	expect(prepared.questions.questions[0]?.preview).toContain("Workflow target: workflow::done");
	f.approve();
	await f.actions.execute("session", "done", "done-answer");
	expect(f.issue.labels).toEqual(["team", "workflow::done"]);
	expect(f.issue.state).toBe("closed");
});

test("done after verified closure needs no local merge receipt and supports read-only recovery", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.close();
	f.recordCloseReceipt();
	f.setLabels(["team", "workflow::in-review", "workflow::backlog"]);
	f.setDirty(true);
	await f.actions.prepare("session", {
		operationId: "done-after-close",
		report: "Closed with explicitly accepted unverified criteria",
		workflowTarget: "workflow::done",
		normalizeWorkflowLabel: true,
	});
	f.approve();
	const result = await f.actions.execute("session", "done-after-close", "answer");
	expect(result).toMatchObject({ workflowTarget: "workflow::done", noteId: 1 });
	expect(f.issue.labels).toEqual(["team", "workflow::done"]);
	expect(f.issue.state).toBe("closed");
	expect(f.writes).toHaveLength(2);
	const payload = f.prepared.get("done-after-close")?.payload as StagePayload;
	expect(await f.actions.observe("session", payload)).toMatchObject({
		result: { stage: "implementation", workflowTarget: "workflow::done", noteId: 1 },
	});
	expect(f.writes).toHaveLength(2);
	f.issue.iid = 39;
	await expect(f.actions.observe("session", payload)).rejects.toThrow(
		"verified-completion-required-for-done",
	);
	f.issue.iid = 38;
	f.reopen();
	await expect(f.actions.observe("session", payload)).rejects.toThrow(
		"verified-completion-required-for-done",
	);
	expect(f.writes).toHaveLength(2);
});

test.each(["no-receipt", "other-issue", "result-issue", "state", "timestamp", "missing-timestamp"])(
	"done refuses closed Issue with %s completion evidence before writes",
	async (mode) => {
		const f = fixture();
		f.binding.stage = "implementation";
		f.close();
		if (mode === "other-issue")
			f.recordCloseReceipt({ ...f.binding.reference, projectId: "other" });
		if (mode === "result-issue")
			f.recordCloseReceipt(f.binding.reference, {
				issue: { ...f.binding.reference, instanceUrl: "https://other.example" },
			});
		if (mode === "state") f.recordCloseReceipt(f.binding.reference, { state: "opened" });
		if (mode === "timestamp") f.recordCloseReceipt(f.binding.reference, { closedAt: "stale" });
		if (mode === "missing-timestamp")
			f.recordCloseReceipt(f.binding.reference, { closedAt: undefined });
		await expect(
			f.actions.prepare("session", {
				operationId: "invalid-done",
				report: "Done",
				workflowTarget: "workflow::done",
				normalizeWorkflowLabel: true,
				continueDespiteChecks: true,
			}),
		).rejects.toThrow("verified-completion-required-for-done");
		expect(f.writes).toEqual([]);
		expect(f.intents).toBe(0);
	},
);

test("done revalidates closure evidence before reserving a write intent", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.close();
	f.recordCloseReceipt();
	await f.actions.prepare("session", {
		operationId: "done",
		report: "Closed",
		workflowTarget: "workflow::done",
		normalizeWorkflowLabel: true,
	});
	f.approve();
	f.recordCloseReceipt(f.binding.reference, { closedAt: "stale" });
	await expect(f.actions.execute("session", "done", "answer")).rejects.toThrow(
		"verified-completion-required-for-done",
	);
	expect(f.writes).toEqual([]);
	expect(f.intents).toBe(0);
});

test.each(["note", "labels"] as const)(
	"done refuses a new closure observed after writing %s",
	async (step) => {
		const f = fixture();
		f.binding.stage = "implementation";
		f.close();
		f.recordCloseReceipt();
		await f.actions.prepare("session", {
			operationId: "done",
			report: "Closed",
			workflowTarget: "workflow::done",
			normalizeWorkflowLabel: true,
		});
		f.approve();
		f.afterWrite((kind) => {
			if (kind === step) f.issue.closedAt = "2026-11-29T14:05:00Z";
		});
		await expect(f.actions.execute("session", "done", "answer")).rejects.toThrow(
			"verified-completion-required-for-done",
		);
		expect(f.writes).toHaveLength(step === "note" ? 1 : 2);
	},
);

test("implementation cannot silently invent an approved design", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	await expect(
		f.actions.prepare("session", { operationId: "implementation", report: "Report" }),
	).rejects.toThrow();
	expect(f.writes).toEqual([]);
});

test("missing design requires a warned card and a real answer", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.setLabels(["team", "workflow::in-progress"]);
	await expect(
		f.actions.prepare("session", { operationId: "impl", report: "Report" }),
	).rejects.toThrow("No completed design receipt was found. Retry with continueDespiteChecks:true");
	const card = await f.actions.prepare("session", {
		operationId: "impl",
		report: "Report",
		continueDespiteChecks: true,
	});
	expect(card.questions.questions[0]?.preview).toContain("Warnings requiring explicit approval:");
	expect(card.questions.questions[0]?.preview).toContain("No completed design receipt");
	await expect(f.actions.execute("session", "impl", "answer")).rejects.toThrow("missing answer");
	expect(f.writes).toEqual([]);
	expect(f.intents).toBe(0);
	f.approve();
	await f.actions.execute("session", "impl", "answer");
	expect(f.writes[1]).toEqual({ labels: ["team", "workflow::in-review"] });
});

test("dirty checkout, closed Issue and invalid multiple labels require explicit reviewed exceptions", async () => {
	const f = fixture();
	f.binding.stage = "implementation";
	f.setLabels(["team", "workflow::backlog", "workflow::in-review"]);
	f.setDirty(true);
	f.close();
	const card = await f.actions.prepare("session", {
		operationId: "impl",
		report: "Report",
		continueDespiteChecks: true,
	});
	const preview = card.questions.questions[0]?.preview;
	for (const warning of [
		"Issue is closed",
		"multiple workflow labels",
		"expected source stage",
		"No completed design receipt",
		"Checkout is dirty",
	])
		expect(preview).toContain(warning);
	await expect(f.actions.execute("session", "impl", "answer")).rejects.toThrow();
	expect(f.writes).toEqual([]);
	f.approve();
	await f.actions.execute("session", "impl", "answer");
	expect(f.writes[1]).toEqual({ labels: ["team", "workflow::in-review"] });
	expect(f.issue.state).toBe("closed");
});

for (const fact of ["issue", "sha", "dirty", "labels", "binding"] as const) {
	test(`warned cards reject changed ${fact} before intent or writes`, async () => {
		const f = fixture();
		f.binding.stage = "implementation";
		f.setDirty(true);
		await f.actions.prepare("session", {
			operationId: "impl",
			report: "Report",
			continueDespiteChecks: true,
		});
		f.approve();
		if (fact === "issue") f.changeIssue();
		if (fact === "sha") f.changeSha();
		if (fact === "dirty") f.setDirty(false);
		if (fact === "labels") f.setLabels(["other"]);
		if (fact === "binding") f.binding.reference.number = 39;
		await expect(f.actions.execute("session", "impl", "answer")).rejects.toThrow();
		expect(f.writes).toEqual([]);
		expect(f.intents).toBe(0);
	});
}
