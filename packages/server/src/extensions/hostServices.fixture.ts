import type { HostSessionServices } from "./inline";

export function fakeHostServices(): HostSessionServices {
	return {
		expectToolResponse: () => {},
		awaitToolResponse: async () => ({ kind: "deferred" }),
		workspaceFiles: {
			check: async () => {},
			checkArtifacts: async (paths) => paths.map((path) => ({ path })),
			ensureArtifactsDir: async () => {},
			scratchDir: "",
			artifactsDir: "",
		},
	};
}
