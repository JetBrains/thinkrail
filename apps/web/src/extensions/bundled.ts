import askUserQuestion from "@thinkrail/ext-ask-user-question/web";
import claudeMem from "@thinkrail/ext-claude-mem/web";
import hintMode from "@thinkrail/ext-hint-mode/web";
import nextSteps from "@thinkrail/ext-next-steps/web";
import outputs from "@thinkrail/ext-outputs/web";
import sessionInsights from "@thinkrail/ext-session-insights/web";
import visualize from "@thinkrail/ext-visualize/web";
import webAccess from "@thinkrail/ext-web-access/web";
import type { RegisteredExtension } from "./loader";

export const webExtensions: readonly RegisteredExtension[] = [
	visualize,
	askUserQuestion,
	hintMode,
	nextSteps,
	outputs,
	sessionInsights,
	webAccess,
	claudeMem,
];
