import { defineServerExtension } from "@thinkrail/extension-api/server";

export default defineServerExtension({
	name: "tomato-issue-workflow",
	title: "Tomato Issue workflow",
	description:
		"Guides Issue implementation through design, validation and delivery using the host's Issue tools.",
	extensions: [],
	skillPackages: ["@thinkrail/ext-tomato-issue-workflow"],
});
