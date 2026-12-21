import type { ServerExtension } from "@thinkrail/extension-sdk/server";
import piWebAccess from "./piWebAccess.js";

export default {
	name: "web-access",
	title: "Web access",
	description:
		"Lets the agent search the web, fetch pages, GitHub repositories, PDFs and videos, and research open-source libraries with its librarian skill.",
	extensions: [piWebAccess],
	childExtensions: [piWebAccess],
	skillPackages: [".."],
} satisfies ServerExtension;
