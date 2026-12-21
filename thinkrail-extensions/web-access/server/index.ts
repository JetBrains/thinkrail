/// <reference path="./piWebAccess.d.ts" />
import type { ServerExtension } from "@thinkrail/extension-sdk/server";

const piWebAccess: ServerExtension["extensions"][number] = async (pi) => {
	const { default: factory } = await import("pi-web-access/dist/index.js");
	await factory(pi);
};

export default {
	name: "web-access",
	title: "Web access",
	description:
		"Lets the agent search the web, fetch pages, GitHub repositories, PDFs and videos, and research open-source libraries with its librarian skill.",
	extensions: [piWebAccess],
	childExtensions: [piWebAccess],
	skillPackages: [".."],
} satisfies ServerExtension;
