import { strArg } from "@thinkrail/extension-api/web";
import { projectRelativePath } from "@/lib";
import { editFilePath } from "../fileTargets";
import { registerToolRenderer } from "../toolRegistry";
import { BashCard } from "./BashCard";
import { EditCard } from "./EditCard";
import { OpenProjectCard, openProjectSummary } from "./OpenProjectCard";
import { ReadCard } from "./ReadCard";
import { RequestReviewCard, requestReviewSummary } from "./RequestReviewCard";
import { ResolveCommentCard } from "./ResolveCommentCard";
import { SpecToolCard, specToolSummary } from "./SpecToolCard";
import { StartWorkspaceCard, startWorkspaceSummary } from "./StartWorkspaceCard";
import "./mcp/register";
import "./subagent/register";
import "./web/register";
import { WriteCard } from "./WriteCard";

registerToolRenderer("bash", BashCard, {
	summary: ({ args }) => strArg(args, "command"),
	width: "content",
});
registerToolRenderer("read", ReadCard, {
	summary: ({ args, workspaceRoot }) => projectRelativePath(strArg(args, "path"), workspaceRoot),
	width: "content",
});
registerToolRenderer("edit", EditCard, {
	summary: ({ args, result, status, workspaceRoot }) =>
		projectRelativePath(editFilePath(args, result, status), workspaceRoot),
	width: "content",
});
registerToolRenderer("write", WriteCard, {
	summary: ({ args, workspaceRoot }) => projectRelativePath(strArg(args, "path"), workspaceRoot),
	width: "content",
});

for (const toolName of [
	"spec_search",
	"spec_grep",
	"spec_get",
	"spec_graph",
	"spec_create",
	"spec_update",
	"spec_delete",
	"spec_validate",
]) {
	registerToolRenderer(toolName, SpecToolCard, { summary: specToolSummary });
}

registerToolRenderer("resolve_comment", ResolveCommentCard, {
	summary: ({ args }) => strArg(args, "commentId"),
});

registerToolRenderer("request_review", RequestReviewCard, {
	summary: requestReviewSummary,
	prominence: "primary",
	defaultExpanded: true,
});

registerToolRenderer("open_project", OpenProjectCard, {
	summary: openProjectSummary,
	prominence: "primary",
	defaultExpanded: true,
});

registerToolRenderer("start_workspace", StartWorkspaceCard, {
	summary: startWorkspaceSummary,
	prominence: "primary",
	defaultExpanded: true,
});
