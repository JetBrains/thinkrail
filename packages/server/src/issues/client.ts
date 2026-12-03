import type { IssuePerson } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { logger } from "../log";
import type {
	IssueCreateInput,
	IssueLabelEvent,
	IssueMember,
	IssueMergeEvidence,
	IssueMergeReadiness,
	IssueMergeRequest,
	IssueMergeRequestFailures,
	IssueMergeRequestInput,
	IssueNote,
	IssueProject,
	IssueRecord,
	IssueUpdate,
	IssueWorkflowRemote,
} from "./remote";
import { issueMergedResultSha } from "./remote";

export type GitLabIssue = IssueRecord;
export type GitLabNote = IssueNote;
export type GitLabLabelEvent = IssueLabelEvent;
export type GitLabMember = IssueMember;
export type GitLabMergeRequest = IssueMergeRequest;
export type GitLabIssueUpdate = IssueUpdate;
export type GitLabMergeRequestInput = IssueMergeRequestInput;
export interface GitLabClientOptions {
	instanceUrl: string;
	project: string | number;
	token: string;
	fetch?: (url: string, init: RequestInit) => Promise<Response>;
	timeoutMs?: number;
	maxBytes?: number;
	maxPages?: number;
	maxItems?: number;
}
export type GitLabProject = IssueProject;
export type GitLabClient = IssueWorkflowRemote;
export interface GitLabGroupIssue extends GitLabIssue {
	projectId: number;
}
export interface GitLabGroupClient {
	group(): Promise<{ id: number; fullPath: string }>;
	projects(): Promise<GitLabProject[]>;
	issues(): Promise<GitLabGroupIssue[]>;
	projectClient(projectId: number): GitLabClient;
}

const log = logger("issues");

function invalid(): never {
	throw new CodedError("RANGE_INVALID", "Invalid Issue API input or response.");
}
function unavailable(): CodedError {
	return new CodedError("RESOURCE_UNAVAILABLE", "Issue API request unavailable.");
}
function limit(): never {
	throw new CodedError("RESOURCE_UNAVAILABLE", "Issue API resource limit exceeded.");
}
function positive(value: number): number {
	if (!Number.isSafeInteger(value) || value <= 0) invalid();
	return value;
}
function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
	return value as Record<string, unknown>;
}
function text(value: unknown): string {
	if (typeof value !== "string") invalid();
	return value;
}
function id(value: unknown): number {
	if (typeof value !== "number") invalid();
	return positive(value);
}
function timestamp(value: unknown): string {
	const result = text(value);
	if (!Number.isFinite(Date.parse(result))) invalid();
	return result;
}
function nullableTimestamp(value: unknown): string | null {
	return value == null ? null : timestamp(value);
}
function person(value: unknown): IssuePerson {
	const user = record(value);
	return { id: id(user.id), name: text(user.name), username: text(user.username) };
}
function issue(value: unknown): GitLabIssue {
	const v = record(value);
	if (!Array.isArray(v.labels) || (v.state !== "opened" && v.state !== "closed")) invalid();
	const labelColors: NonNullable<GitLabIssue["labelColors"]> = [];
	const labels = v.labels.map((label) => {
		if (typeof label === "string") return label;
		const item = record(label);
		const name = text(item.name);
		if (typeof item.color === "string" && /^#?[a-fA-F0-9]{6}$/.test(item.color)) {
			const color = `#${item.color.replace(/^#/, "").toUpperCase()}`;
			const textColor =
				typeof item.text_color === "string" && /^#?[a-fA-F0-9]{6}$/.test(item.text_color)
					? `#${item.text_color.replace(/^#/, "").toUpperCase()}`
					: undefined;
			labelColors.push({ name, color, ...(textColor ? { textColor } : {}) });
		}
		return name;
	});
	return {
		iid: id(v.iid),
		title: text(v.title),
		description: v.description === null ? "" : text(v.description),
		state: v.state,
		labels,
		...(labelColors.length ? { labelColors } : {}),
		...(Object.hasOwn(v, "assignees")
			? { assignees: Array.isArray(v.assignees) ? v.assignees.map(person) : invalid() }
			: Object.hasOwn(v, "assignee")
				? { assignees: v.assignee === null ? [] : [person(v.assignee)] }
				: {}),
		...(Object.hasOwn(v, "author") ? { author: v.author === null ? null : person(v.author) } : {}),
		updatedAt: timestamp(v.updated_at),
		closedAt: nullableTimestamp(v.closed_at),
	};
}
function identifier(value: unknown): string {
	const result = text(value);
	if (
		!result ||
		result.trim() !== result ||
		[...result].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
	)
		invalid();
	return result;
}
function commitSha(value: unknown): string {
	const result = text(value);
	if (!/^[a-fA-F0-9]{40}$/.test(result)) invalid();
	return result;
}
function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null {
	return value == null ? null : parse(value);
}
function boolean(value: unknown): boolean {
	if (typeof value !== "boolean") invalid();
	return value;
}
function branchName(value: unknown): string {
	const result = identifier(value);
	if (
		/\s/.test(result) ||
		[...result].some(
			(character) => "~^:?*[".includes(character) || character.charCodeAt(0) === 92,
		) ||
		result.includes("..") ||
		result.includes("@{") ||
		result === "@" ||
		result.startsWith("-") ||
		result.endsWith(".") ||
		result.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
	)
		invalid();
	return result;
}
// A self-hosted instance may serve HTTP only; both schemes stay accepted, credentials never.
function httpCloneUrl(value: unknown): string {
	const result = identifier(value);
	const url = new URL(result);
	if (
		!(url.protocol === "https:" || url.protocol === "http:") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.href !== result ||
		url.pathname === "/"
	)
		invalid();
	return result;
}
function sshCloneUrl(value: unknown): string {
	const result = identifier(value);
	if (/\s|[?#]/.test(result) || [...result].some((character) => character.charCodeAt(0) === 92))
		invalid();
	if (result.startsWith("ssh://")) {
		const url = new URL(result);
		if (
			!url.hostname ||
			url.password ||
			url.search ||
			url.hash ||
			!url.pathname ||
			url.pathname === "/" ||
			url.href !== result
		)
			invalid();
	} else if (!/^(?:[a-zA-Z0-9._-]+@)?[a-zA-Z0-9.-]+:[^:]+$/.test(result)) invalid();
	return result;
}
function mergeRequest(value: unknown): GitLabMergeRequest {
	const v = record(value);
	if (v.state !== "opened" && v.state !== "closed" && v.state !== "merged" && v.state !== "locked")
		invalid();
	const webUrl = identifier(v.web_url);
	const url = new URL(webUrl);
	if (
		!(url.protocol === "https:" || url.protocol === "http:") ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		invalid();
	return {
		id: id(v.id),
		iid: id(v.iid),
		webUrl,
		state: v.state,
		sourceBranch: identifier(v.source_branch),
		targetBranch: identifier(v.target_branch),
		sha: nullable(v.sha, commitSha),
		mergeStatus: identifier(v.merge_status),
		sourceProjectId: nullable(v.source_project_id, id),
		targetProjectId: nullable(v.target_project_id, id),
		draft: nullable(v.draft, boolean),
		detailedMergeStatus: nullable(v.detailed_merge_status, identifier),
		mergeCommitSha: nullable(v.merge_commit_sha, commitSha),
		squashCommitSha: nullable(v.squash_commit_sha, commitSha),
		headPipeline: nullable(v.head_pipeline, (value) => {
			const pipeline = record(value);
			return {
				id: nullable(pipeline.id, id),
				sha: nullable(pipeline.sha, commitSha),
				status: identifier(pipeline.status),
			};
		}),
	};
}
function matchingIid<T extends { iid: number }>(parse: (value: unknown) => T, iid: number) {
	return (value: unknown): T => {
		const result = parse(value);
		if (result.iid !== iid) invalid();
		return result;
	};
}
function note(value: unknown): GitLabNote {
	const v = record(value);
	const author = v.author == null ? null : record(v.author);
	return {
		id: id(v.id),
		body: text(v.body),
		createdAt: timestamp(v.created_at),
		author: author ? { name: text(author.name), username: text(author.username) } : null,
		system: v.system === true,
	};
}
function labelEvent(value: unknown): GitLabLabelEvent {
	const v = record(value);
	if (v.action !== "add" && v.action !== "remove") invalid();
	return {
		id: id(v.id),
		action: v.action,
		userId: id(record(v.user).id),
		label: v.label === null ? null : text(record(v.label).name),
		createdAt: timestamp(v.created_at),
	};
}
function gitLabTransport(options: GitLabClientOptions, scope: "projects" | "groups") {
	let base: URL;
	try {
		base = new URL(options.instanceUrl);
	} catch {
		return invalid();
	}
	if (
		!["https:", "http:"].includes(base.protocol) ||
		base.username ||
		base.password ||
		base.search ||
		base.hash ||
		!options.token ||
		/[\r\n]/.test(options.token)
	)
		invalid();
	const project =
		typeof options.project === "number" ? String(positive(options.project)) : options.project;
	if (
		!project ||
		project.trim() !== project ||
		/[?#\\]/.test(project) ||
		[...project].some((character) => character.charCodeAt(0) < 32) ||
		project.split("/").some((part) => !part || part === "." || part === "..")
	)
		invalid();
	const timeoutMs = positive(options.timeoutMs ?? 15000);
	const maxBytes = positive(options.maxBytes ?? 2_000_000);
	const maxPages = positive(options.maxPages ?? 100);
	const maxItems = positive(options.maxItems ?? 10000);
	if (timeoutMs > 60000 || maxBytes > 10_000_000 || maxPages > 1000 || maxItems > 100000) invalid();
	const apiRoot = `${base.toString().replace(/\/$/, "")}/api/v4`;
	const root = `${apiRoot}/${scope}/${encodeURIComponent(project)}`;
	const fetcher = options.fetch ?? fetch;
	const token = options.token;
	const encodedToken = encodeURIComponent(token);
	const escapedToken = JSON.stringify(token).slice(1, -1);
	if (root.includes(token) || root.includes(encodedToken)) invalid();
	async function request(
		path: string,
		deadline: number,
		write?: { method: "POST" | "PUT" | "DELETE"; body: string },
		requestRoot = root,
		format: "json" | "text" = "json",
	): Promise<{ value: unknown; next: string | null }> {
		const remaining = deadline - Date.now();
		if (remaining <= 0) throw unavailable();
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		const work = async () => {
			const response = await fetcher(`${requestRoot}${path}`, {
				...(write ? { method: write.method, body: write.body } : {}),
				headers: {
					"PRIVATE-TOKEN": token,
					Accept: format === "text" ? "text/plain" : "application/json",
					...(write ? { "Content-Type": "application/json" } : {}),
				},
				redirect: "error",
				signal: controller.signal,
			});
			if (response.status < 200 || response.status >= 300 || response.redirected) {
				await response.body?.cancel();
				// Classifier only: the status and redirect flag, never the URL, headers or body.
				log.warn(
					`gitlab request rejected (status ${response.status}${response.redirected ? ", redirected" : ""})`,
				);
				throw unavailable();
			}
			if (write?.method === "DELETE") {
				await response.body?.cancel();
				if (response.status !== 204) throw unavailable();
				return { value: null, next: null };
			}
			const length = response.headers.get("content-length");
			if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
				await response.body?.cancel();
				limit();
			}
			const reader = response.body?.getReader();
			if (!reader) invalid();
			activeReader = reader;
			const chunks: Uint8Array[] = [];
			let size = 0;
			try {
				while (true) {
					const part = await reader.read();
					if (part.done) break;
					size += part.value.byteLength;
					if (size > maxBytes) {
						await reader.cancel();
						limit();
					}
					chunks.push(part.value);
				}
			} finally {
				reader.releaseLock();
			}
			const bytes = new Uint8Array(size);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.byteLength;
			}
			const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
			const value: unknown = format === "text" ? body : JSON.parse(body);
			const serialized = JSON.stringify(value);
			if (
				serialized.includes(token) ||
				serialized.includes(escapedToken) ||
				serialized.includes(encodedToken)
			)
				throw unavailable();
			return { value, next: response.headers.get("x-next-page") };
		};
		try {
			return await Promise.race([
				work(),
				new Promise<never>((_resolve, reject) => {
					timer = setTimeout(() => {
						controller.abort();
						reject(unavailable());
					}, remaining);
				}),
			]);
		} catch {
			controller.abort();
			void activeReader?.cancel().catch(() => undefined);
			throw unavailable();
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	}
	async function list<T>(
		path: string,
		parse: (value: unknown) => T,
		deadline = Date.now() + timeoutMs,
	): Promise<T[]> {
		const result: T[] = [];
		for (let page = 1; page <= maxPages; page++) {
			const response = await request(
				`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
				deadline,
			);
			if (!Array.isArray(response.value)) invalid();
			if (response.value.length > 100 || result.length + response.value.length > maxItems) limit();
			result.push(...response.value.map(parse));
			if (response.next === "") return result;
			if (response.next === null) {
				if (response.value.length < 100) return result;
			} else if (response.next !== String(page + 1)) invalid();
		}
		return limit();
	}
	async function decoded<T>(
		path: string,
		parse: (value: unknown) => T,
		write?: { method: "POST" | "PUT"; body: Record<string, unknown> },
		requestRoot = root,
	): Promise<T> {
		const payload = write && { method: write.method, body: JSON.stringify(write.body) };
		if (payload && (payload.body.includes(escapedToken) || payload.body.includes(encodedToken)))
			invalid();
		try {
			return parse((await request(path, Date.now() + timeoutMs, payload, requestRoot)).value);
		} catch {
			// A failed write may already have reached GitLab. Callers must reconcile it.
			throw unavailable();
		}
	}
	async function trace(path: string, deadline: number): Promise<string> {
		return text((await request(path, deadline, undefined, root, "text")).value);
	}
	return { request, list, decoded, trace, apiRoot, timeoutMs, token, encodedToken, project };
}

function projectMetadata(response: unknown): GitLabProject {
	const value = record(response);
	return {
		id: id(value.id),
		pathWithNamespace: text(value.path_with_namespace),
		defaultBranch: nullable(value.default_branch, branchName),
		httpUrlToRepo: nullable(value.http_url_to_repo, httpCloneUrl),
		sshUrlToRepo: nullable(value.ssh_url_to_repo, sshCloneUrl),
	};
}

export function createGitLabGroupClient(options: GitLabClientOptions): GitLabGroupClient {
	const { decoded, list, project: group } = gitLabTransport(options, "groups");
	return {
		group: () =>
			decoded("", (response) => {
				const value = record(response);
				const groupId = id(value.id);
				if (/^\d+$/.test(group) && groupId !== Number(group)) invalid();
				return { id: groupId, fullPath: text(value.full_path) };
			}),
		projects: () => list("/projects?include_subgroups=true&with_shared=false", projectMetadata),
		issues: () =>
			list("/issues?scope=all&state=all&with_labels_details=true", (response) => ({
				...issue(response),
				projectId: id(record(response).project_id),
			})),
		projectClient: (projectId) => createGitLabClient({ ...options, project: positive(projectId) }),
	};
}

export function createGitLabClient(options: GitLabClientOptions): GitLabClient {
	const { request, list, decoded, trace, apiRoot, timeoutMs, token, encodedToken, project } =
		gitLabTransport(options, "projects");
	return {
		createIssue: async (input: IssueCreateInput) => {
			record(input);
			return decoded("/issues", issue, {
				method: "POST",
				body: { title: identifier(input.title), description: text(input.description) },
			});
		},
		updateIssue: async (iid, input) => {
			const path = `/issues/${positive(iid)}`;
			record(input);
			const body: Record<string, unknown> = {};
			if (input.description !== undefined) body.description = text(input.description);
			if (input.labels !== undefined) {
				if (!Array.isArray(input.labels)) invalid();
				body.labels = input.labels
					.map((label) => {
						const value = identifier(label);
						if (value.includes(",")) invalid();
						return value;
					})
					.join(",");
			}
			if (Object.keys(body).length === 0) invalid();
			return decoded(path, matchingIid(issue, iid), { method: "PUT", body });
		},
		deleteNote: async (iid, noteId) => {
			const path = `/issues/${positive(iid)}/notes/${positive(noteId)}`;
			const value = record((await request(path, Date.now() + timeoutMs)).value);
			if (value.id !== noteId || value.system === true) invalid();
			await request(path, Date.now() + timeoutMs, { method: "DELETE", body: "" });
		},
		addNote: async (iid, body) =>
			decoded(`/issues/${positive(iid)}/notes`, note, {
				method: "POST",
				body: { body: text(body) },
			}),
		mergeRequests: async (sourceBranch) => {
			const branch = identifier(sourceBranch);
			const query = new URLSearchParams({ source_branch: branch, scope: "all", state: "all" });
			if (branch.includes(token) || query.toString().includes(encodedToken)) invalid();
			const path = `/merge_requests?${query}`;
			try {
				return await list(path, (value) => {
					const result = mergeRequest(value);
					if (result.sourceBranch !== branch) invalid();
					return result;
				});
			} catch {
				throw unavailable();
			}
		},
		createMergeRequest: async (input) => {
			record(input);
			if (input.draft !== undefined) boolean(input.draft);
			const title = identifier(input.title);
			return decoded("/merge_requests", mergeRequest, {
				method: "POST",
				body: {
					source_branch: identifier(input.sourceBranch),
					target_branch: identifier(input.targetBranch),
					title: input.draft && !/^(?:Draft|WIP):/i.test(title) ? `Draft: ${title}` : title,
					description: text(input.description),
				},
			});
		},
		mergeRequest: async (iid) =>
			decoded(`/merge_requests/${positive(iid)}`, matchingIid(mergeRequest, iid)),
		mergeRequestFailures: async (iid, expectedSha): Promise<IssueMergeRequestFailures> => {
			const mrId = positive(iid);
			const expected = commitSha(expectedSha);
			const deadline = Date.now() + timeoutMs;
			const readMr = async () =>
				matchingIid(mergeRequest, mrId)((await request(`/merge_requests/${mrId}`, deadline)).value);
			const before = await readMr();
			const pipeline = before.headPipeline;
			if (before.sha !== expected || pipeline?.sha !== expected || !pipeline.id)
				throw unavailable();
			const pipelineId = pipeline.id;
			const jobs = await list(
				`/pipelines/${pipelineId}/jobs?scope%5B%5D=failed&include_retried=false`,
				(value) => {
					const job = record(value);
					const jobPipeline = record(job.pipeline);
					if (
						job.status !== "failed" ||
						id(jobPipeline.id) !== pipelineId ||
						commitSha(jobPipeline.sha) !== expected ||
						commitSha(record(job.commit).id) !== expected
					)
						throw unavailable();
					return {
						id: id(job.id),
						name: text(job.name),
						stage: text(job.stage),
						failureReason: nullable(job.failure_reason, text),
					};
				},
				deadline,
			);
			const failures: IssueMergeRequestFailures["jobs"] = [];
			for (const job of jobs.slice(0, 10)) {
				let log: IssueMergeRequestFailures["jobs"][number]["trace"];
				try {
					const body = await trace(`/jobs/${job.id}/trace`, deadline);
					log = { status: "available", text: body.slice(-16000), truncated: body.length > 16000 };
				} catch {
					log = { status: "unavailable" };
				}
				failures.push({ ...job, trace: log });
			}
			const after = await readMr();
			if (JSON.stringify(before) !== JSON.stringify(after)) throw unavailable();
			return {
				pipelineId,
				sha: expected,
				omittedJobs: Math.max(0, jobs.length - failures.length),
				jobs: failures,
			};
		},
		mergeReadiness: async (iid, expectedSha): Promise<IssueMergeReadiness> => {
			const mrId = positive(iid);
			const expected = commitSha(expectedSha);
			const before = await decoded(`/merge_requests/${mrId}`, matchingIid(mergeRequest, mrId));
			let checks: IssueMergeReadiness["checks"] = "unknown";
			let approval: IssueMergeReadiness["approval"] = "unknown";
			let approvalFacts: unknown = null;
			if (before.sha !== expected) throw unavailable();
			try {
				approvalFacts = await decoded(`/merge_requests/${mrId}/approvals`, (value) => {
					const facts = record(value);
					if (facts.iid !== undefined && facts.iid !== mrId) invalid();
					if (facts.id !== undefined && facts.id !== before.id) invalid();
					return facts;
				});
				const facts = record(approvalFacts);
				if (
					typeof facts.approvals_left === "number" &&
					Number.isSafeInteger(facts.approvals_left) &&
					facts.approvals_left >= 0
				) {
					approval = facts.approvals_left === 0 ? "satisfied" : "required";
				}
			} catch {
				// CE, permissions and older servers may not expose approval policy.
				approval = "unknown";
			}
			if (before.sha === expected && before.headPipeline?.sha === expected) {
				const pipelineStatus = before.headPipeline.status.toLowerCase();
				checks =
					pipelineStatus === "success"
						? "passed"
						: ["failed", "canceled", "skipped"].includes(pipelineStatus)
							? "failed"
							: [
										"pending",
										"running",
										"created",
										"preparing",
										"waiting_for_resource",
										"scheduled",
									].includes(pipelineStatus)
								? "pending"
								: "unknown";
			}
			const after = await decoded(`/merge_requests/${mrId}`, matchingIid(mergeRequest, mrId));
			if (JSON.stringify(before) !== JSON.stringify(after)) throw unavailable();
			return {
				iid: mrId,
				expectedSha: expected,
				actualSha: before.sha,
				sourceBranch: before.sourceBranch,
				targetBranch: before.targetBranch,
				checks,
				approval,
				snapshot: JSON.stringify([before, checks, approval]),
			};
		},

		setMergeRequestReady: async (iid) => {
			const id = positive(iid);
			const current = await decoded(`/merge_requests/${id}`, matchingIid(mergeRequest, id));
			if (current.state !== "opened" || current.draft !== true) invalid();
			const detail = record((await request(`/merge_requests/${id}`, Date.now() + timeoutMs)).value);
			const title = identifier(detail.title);
			const readyTitle = title.replace(/^(?:Draft|WIP):\s*/i, "");
			if (!readyTitle || readyTitle === title) invalid();
			const updated = await decoded(`/merge_requests/${id}`, matchingIid(mergeRequest, id), {
				method: "PUT",
				body: { title: readyTitle },
			});
			if (updated.sha !== current.sha) invalid();
			return updated;
		},
		mergeEvidence: async (iid): Promise<IssueMergeEvidence> => {
			const mrId = positive(iid);
			const mr = await decoded(`/merge_requests/${mrId}`, matchingIid(mergeRequest, mrId));
			const mergeCommitSha = issueMergedResultSha(mr, "gitlab");
			const targetSha = await decoded(
				`/repository/branches/${encodeURIComponent(mr.targetBranch)}`,
				(value) => {
					const branch = record(value);
					if (branch.name !== mr.targetBranch) invalid();
					return commitSha(record(branch.commit).id);
				},
			);
			let relationship: IssueMergeEvidence["relationship"] = "unknown";
			if (mergeCommitSha) {
				try {
					const common = await decoded(
						`/repository/merge_base?refs[]=${encodeURIComponent(mergeCommitSha)}&refs[]=${encodeURIComponent(targetSha)}`,
						(value) => commitSha(record(value).id),
					);
					relationship = common === mergeCommitSha ? "ancestor" : "not-ancestor";
				} catch {
					// Unavailable ancestry is not negative proof.
				}
			}
			return {
				iid: mrId,
				targetBranch: mr.targetBranch,
				mergeCommitSha,
				targetSha,
				relationship,
				snapshot: JSON.stringify([
					mr.id,
					mr.iid,
					mr.targetBranch,
					mergeCommitSha,
					targetSha,
					relationship,
				]),
			};
		},
		mergeMergeRequest: async (iid, sha) => {
			const id = positive(iid);
			const expectedSha = commitSha(sha);
			const response = await decoded(`/merge_requests/${id}/merge`, matchingIid(mergeRequest, id), {
				method: "PUT",
				body: { sha: expectedSha },
			});
			const merged = await decoded(`/merge_requests/${id}`, matchingIid(mergeRequest, id));
			if (
				response.state !== "merged" ||
				response.sha !== expectedSha ||
				merged.state !== "merged" ||
				merged.sha !== expectedSha
			)
				invalid();
			return merged;
		},
		targetBranchSha: async (branch) => {
			const name = branchName(branch);
			return decoded(`/repository/branches/${encodeURIComponent(name)}`, (value) => {
				const result = record(value);
				if (result.name !== name) invalid();
				return commitSha(record(result.commit).id);
			});
		},
		closeIssue: async (iid) =>
			decoded(`/issues/${positive(iid)}`, matchingIid(issue, iid), {
				method: "PUT",
				body: { state_event: "close" },
			}),
		provider: "gitlab" as const,
		project: () =>
			decoded("", (response) => {
				const result = projectMetadata(response);
				if (/^\d+$/.test(project) && result.id !== Number(project)) invalid();
				return result;
			}),
		currentUser: () =>
			decoded("/user", (value) => ({ id: id(record(value).id) }), undefined, apiRoot),
		issue: async (iid) =>
			issue((await request(`/issues/${positive(iid)}`, Date.now() + timeoutMs)).value),
		issues: () => list("/issues?with_labels_details=true", issue),
		notes: (iid) => list(`/issues/${positive(iid)}/notes`, note),
		labelEvents: (iid) => list(`/issues/${positive(iid)}/resource_label_events`, labelEvent),
		member: async (userId) => {
			const v = record(
				(await request(`/members/all/${positive(userId)}`, Date.now() + timeoutMs)).value,
			);
			if (
				id(v.id) !== userId ||
				typeof v.access_level !== "number" ||
				!Number.isSafeInteger(v.access_level)
			)
				invalid();
			return { userId, accessLevel: v.access_level };
		},
	};
}
