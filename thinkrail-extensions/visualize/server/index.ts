import type { ServerExtension } from "@thinkrail/extension-sdk/server";
import { createVisualizeExtension, visualizedPaths } from "@thinkrail/pi-visualize";
import { strictMermaidValidator } from "./mermaid";
import { visualizationSaver } from "./save";

export default {
	name: "visualize",
	title: "Visualize",
	description:
		"Lets the agent draw Mermaid diagrams, side-by-side option comparisons, and rendered file previews or before/after mockups in chat.",
	extensions: [],
	sessionExtensions: (session) => [
		createVisualizeExtension({
			validateMermaid: strictMermaidValidator,
			checkFile: session.workspaceFiles.check,
			scratchDir: session.workspaceFiles.scratchDir,
			...(session.workspaceFiles.artifactsDir
				? {
						saveVisualization: visualizationSaver(
							`${session.workspaceFiles.artifactsDir}visualize/`,
							session.workspaceFiles.ensureArtifactsDir,
						),
					}
				: {}),
		}),
	],
	artifactTools: { visualize: { presented: visualizedPaths } },
} satisfies ServerExtension;
