import { defineServerExtension } from "@thinkrail/extension-api/server";
import workflow from "pi-thinkrail-workflow/index.ts";

export default defineServerExtension({
	name: "workflow",
	title: "Workflow",
	description:
		"Routes feature, bug-fix, pull-request and project-setup work through ThinkRail's workflow skills, such as brainstorming, shipping a PR and reviewing a PR. Turn it off to use your own process skills.",
	extensions: [workflow],
	skillPackages: ["pi-thinkrail-workflow"],
});
