import {
	arr,
	bool,
	compile,
	int,
	map,
	obj,
	opt,
	type Static,
	type StaticObject,
	str,
	unknown,
} from "@earendil-works/pi-schema";
import type {
	Actor,
	CheckRun,
	PageInfo,
	PullRequest,
	PullRequestReview,
	Repository,
	StatusContext,
} from "@octokit/graphql-schema";
import { fieldsOf, keepValidFields, parseJson } from "@thinkrail/shared/checkedJson";

const open = { open: true } as const;
const optText = opt(str());
const reviewId = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const optCount = opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));

export const pullRequestFields = fieldsOf<PullRequest>();
const login = fieldsOf<Actor>()({ login: str() });

export const prHeadFields = pullRequestFields({
	headRepositoryOwner: opt(obj(login, open)),
	headRepository: opt(obj(fieldsOf<Repository>()({ name: str() }), open)),
});

const githubRowFields = pullRequestFields({
	number: opt(reviewId),
	url: optText,
	state: optText,
	mergedAt: optText,
	closedAt: optText,
	createdAt: optText,
});
const githubDetailFields = {
	...pullRequestFields({
		isDraft: opt(bool()),
		baseRefName: optText,
		reviewDecision: optText,
		mergeStateStatus: optText,
	}),
	statusCheckRollup: opt(arr(unknown())),
	latestReviews: opt(arr(unknown())),
};
const gitlabRowFields = {
	iid: opt(reviewId),
	web_url: optText,
	webUrl: optText,
	state: optText,
	merged_at: optText,
	closed_at: optText,
	created_at: optText,
};

export function jsonFields(...groups: object[]): string {
	return groups.flatMap(Object.keys).join(",");
}

export const OPEN_REVIEW_FIELDS = jsonFields(githubRowFields, githubDetailFields, prHeadFields);
export const SETTLED_REVIEW_FIELDS = jsonFields(githubRowFields, prHeadFields);

const ReviewListRow = obj(
	{ ...prHeadFields, ...gitlabRowFields, ...githubRowFields, ...githubDetailFields },
	open,
);
export type ReviewListRow = Static<typeof ReviewListRow>;
const reviewListRow = compile(ReviewListRow);

const CheckItem = obj(
	{
		...fieldsOf<CheckRun>()({
			__typename: optText,
			status: optText,
			conclusion: optText,
			name: optText,
			startedAt: optText,
			completedAt: optText,
		}),
		...fieldsOf<StatusContext>()({ state: optText, context: optText, createdAt: optText }),
		workflowName: optText,
	},
	open,
);
export type CheckItem = Static<typeof CheckItem>;
const checkItem = compile(CheckItem);

const LatestReview = obj(
	fieldsOf<PullRequestReview>()({ author: obj(login, open), state: str() }),
	open,
);
export type LatestReview = Static<typeof LatestReview>;
const latestReview = compile(LatestReview);

const optBool = opt(bool());
const repoSettingsFields = fieldsOf<Repository>()({
	mergeCommitAllowed: optBool,
	squashMergeAllowed: optBool,
	rebaseMergeAllowed: optBool,
	deleteBranchOnMerge: optBool,
});
export const REPO_SETTINGS_FIELDS = jsonFields(repoSettingsFields);
const repoSettings = compile(obj(repoSettingsFields, open));

const pageInfoFields = fieldsOf<PageInfo>()({ hasNextPage: bool(), endCursor: str() });
const authorFields = pullRequestFields({ author: obj(login, open) });
const sizeFields = pullRequestFields({
	additions: optCount,
	deletions: optCount,
	changedFiles: optCount,
});
const summaryFields = pullRequestFields({
	number: reviewId,
	title: optText,
	url: str(),
	state: str(),
	isDraft: optBool,
	headRefName: optText,
	baseRefName: str(),
	updatedAt: optText,
});

const selection = (fields: object) => Object.keys(fields).join(" ");
const PAGE_INFO = `pageInfo { ${selection(pageInfoFields)} }`;
const AUTHOR = `author { ${selection(login)} }`;
const REVIEW_REQUESTS = `reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { ${selection(login)} } } } }`;

export function searchQuery(pageSize: number): string {
	return `query($q: String!, $after: String) {
  viewer { ${selection(login)} }
  search(query: $q, type: ISSUE, first: ${pageSize}, after: $after) {
    ${PAGE_INFO}
    nodes { ... on PullRequest { ${selection(summaryFields)} ${AUTHOR} ${REVIEW_REQUESTS} } }
  }
}`;
}

export function authorsQuery(pageSize: number): string {
	return `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: ${pageSize}, after: $after) {
    ${PAGE_INFO}
    nodes { ... on PullRequest { ${AUTHOR} } }
  }
}`;
}

const sizeAlias = (number: number) => `p${number}`;

export function sizesQuery(numbers: readonly number[]): string {
	const rows = numbers.map(
		(number) => `${sizeAlias(number)}: pullRequest(number: ${number}) { ${selection(sizeFields)} }`,
	);
	return `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
${rows.join("\n")}
  }
}`;
}

const user = compile(obj(login, open));
const reviewRequest = compile(obj({ requestedReviewer: obj(login, open) }, open));
const nextPage = compile(obj({ pageInfo: obj(pageInfoFields, open) }, open));
const pullRequestNode = compile(obj({ number: unknown() }, open));
const authorNode = compile(obj(authorFields, open));
const searchReply = compile(
	obj(
		{
			data: obj({ viewer: opt(unknown()), search: obj({ nodes: arr(unknown()) }, open) }, open),
		},
		open,
	),
);
const sizesReply = compile(obj({ data: obj({ repository: map(unknown()) }, open) }, open));

const PullRequestSizeRow = obj(sizeFields, open);
export type PullRequestSizeRow = Static<typeof PullRequestSizeRow>;
const pullRequestSizeRow = compile(PullRequestSizeRow);

const PullRequestRow = obj(
	{
		...summaryFields,
		...sizeFields,
		author: opt(authorFields.author),
		reviewRequests: opt(obj({ nodes: arr(unknown()) }, open)),
	},
	open,
);
export const VIEW_FIELDS = jsonFields(summaryFields, authorFields, sizeFields);
export type PullRequestRow = Static<typeof PullRequestRow>;
const pullRequestRow = compile(PullRequestRow);

export function readReviewListRows(output: string): ReviewListRow[] | null {
	const reply = parseJson(output);
	if (!Array.isArray(reply)) return null;
	const rows = reply.map((row) => keepValidFields(row, reviewListRow));
	return rows.every((row) => row !== null) ? rows : null;
}

export function readCheckItems(rollup: readonly unknown[]): CheckItem[] {
	return rollup.flatMap((item) => keepValidFields(item, checkItem) ?? []);
}

export function readLatestReviews(reviews: readonly unknown[]): LatestReview[] {
	return reviews.filter(latestReview.check);
}

export function readRepoSettings(output: string) {
	return keepValidFields(parseJson(output), repoSettings);
}

export function readSearch(output: string) {
	const reply = parseJson(output);
	if (!searchReply.check(reply)) return null;
	const { viewer, search } = reply.data;
	const pageInfo = nextPage.check(search) ? search.pageInfo : null;
	return {
		viewer: user.check(viewer) ? viewer.login : "",
		nodes: search.nodes,
		...(pageInfo?.hasNextPage && pageInfo.endCursor ? { nextCursor: pageInfo.endCursor } : {}),
	};
}

export const isPullRequestNode = pullRequestNode.check;

export function readPullRequestRow(value: unknown): PullRequestRow | null {
	return keepValidFields(value, pullRequestRow);
}

export function readRequestedLogins(row: PullRequestRow): string[] {
	const nodes = row.reviewRequests?.nodes ?? [];
	return nodes.filter(reviewRequest.check).map((node) => node.requestedReviewer.login);
}

export function readAuthorLogins(nodes: readonly unknown[]): string[] {
	return nodes.filter(authorNode.check).map((node) => node.author.login);
}

export function readPullRequestSizes(
	output: string,
): (number: number) => PullRequestSizeRow | null {
	const reply = parseJson(output);
	const repository = sizesReply.check(reply) ? reply.data.repository : {};
	return (number) => keepValidFields(repository[sizeAlias(number)], pullRequestSizeRow);
}

export function headRepositorySlug(row: StaticObject<typeof prHeadFields>): string | null {
	const login = row.headRepositoryOwner?.login;
	const name = row.headRepository?.name;
	return login && name ? `${login}/${name}`.toLowerCase() : null;
}
