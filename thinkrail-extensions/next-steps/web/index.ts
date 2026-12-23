import type { WebExtension } from "@thinkrail/extension-sdk/web";
import { SuggestionsList } from "./SuggestionsList";
import { isRefused, readSuggestions } from "./suggestions";

export default {
	name: "next-steps",
	description: "settings.extensions.next-steps.description",
	toolRenderers: {
		suggest_next_steps: {
			renderer: SuggestionsList,
			options: {
				summary: ({ args, result }, translate) =>
					isRefused(result)
						? translate("nextSteps.refused.summary")
						: translate("nextSteps.summary", { count: readSuggestions(args, result).length }),
				composerSuggestions: readSuggestions,
			},
		},
	},
} satisfies WebExtension;
