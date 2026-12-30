import { defineWebExtension, strArg } from "@thinkrail/extension-sdk/web";
import { VisualizationCard } from "./VisualizationCard";

export default defineWebExtension({
	name: "visualize",
	description: "settings.extensions.visualize.description",
	toolRenderers: {
		visualize: {
			renderer: VisualizationCard,
			options: {
				prominence: "primary",
				width: "content",
				defaultExpanded: true,
				summary: ({ args }, translate) => {
					const title = strArg(args, "title");
					if (title) return title;
					if (strArg(args, "type") === "comparison") {
						const count = Array.isArray(args.options) ? args.options.length : 0;
						return translate("visualize.summary.comparison", { count });
					}
					if (strArg(args, "type") === "file") {
						const path = strArg(args, "path");
						const before = strArg(args, "before");
						return before && path
							? translate("visualize.summary.fileComparison", { before, path })
							: path || translate("visualize.summary.file");
					}
					return translate("visualize.summary.diagram");
				},
			},
		},
	},
});
