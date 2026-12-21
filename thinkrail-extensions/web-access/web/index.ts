import { defineWebExtension } from "@thinkrail/extension-sdk/web";
import { WebFetchCard, webFetchSummary } from "./WebFetchCard";
import { WebSearchCard, webSearchSummary } from "./WebSearchCard";
import { storedContentSummary, WebStoredContentCard } from "./WebStoredContentCard";

export default defineWebExtension({
	name: "web-access",
	description: "settings.extensions.web-access.description",
	toolRenderers: {
		web_search: { renderer: WebSearchCard, options: { summary: webSearchSummary } },
		fetch_content: { renderer: WebFetchCard, options: { summary: webFetchSummary } },
		get_search_content: {
			renderer: WebStoredContentCard,
			options: { summary: storedContentSummary },
		},
	},
});
