import { expect, test } from "bun:test";
import {
	type PiPackageScope,
	type PiPackageSummary,
	type PiPackagesCatalog,
	parsePiPackageInput,
} from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { TooltipProvider } from "@thinkrail/ui/tooltip";
import { renderToStaticMarkup } from "react-dom/server";
import { RequestError, RequestTimeoutError } from "@/transport";
import {
	describeSource,
	InstallPackageBody,
	type InstallStep,
	installFailureOutcome,
	installFailureText,
	installStepHeader,
	sourceDisplayName,
} from "./InstallPackageDialog";

const CATALOG: PiPackagesCatalog = {
	agentDir: "/home/me/.config/pi-work/agent",
	settingsPath: "/home/me/.config/pi-work/agent/settings.json",
	projectSettingsPath: "/repo/.pi/settings.json",
	projectTrusted: true,
	packages: [],
	loose: [],
	builtins: [],
};

const SUMMARY: PiPackageSummary = {
	identity: "npm:@acme/pi-jira",
	source: "npm:@acme/pi-jira@1.4.2",
	kind: "npm",
	scope: "user",
	name: "@acme/pi-jira",
	version: "1.4.2",
	installedPath: "/x",
	switchKeys: ["npm:@acme/pi-jira"],
	enabled: true,
	resources: [],
};

test("describeSource echoes npm (pinned or not), git and local sources", () => {
	expect(describeSource(t, "npm:@acme/pi-jira@1.4.2")).toBe("npm · @acme/pi-jira, pinned to 1.4.2");
	expect(describeSource(t, "npm:@acme/pi-jira")).toBe("npm · @acme/pi-jira");
	expect(describeSource(t, "npm:pi-plain@^1")).toBe("npm · pi-plain");
	expect(describeSource(t, "git:github.com/acme/pi-tools@v2")).toBe(
		"git · github.com/acme/pi-tools@v2",
	);
	expect(describeSource(t, "https://github.com/acme/pi-tools.git")).toBe(
		"git · https://github.com/acme/pi-tools",
	);
	expect(describeSource(t, "~/dev/pi/tools")).toBe("local folder or file · ~/dev/pi/tools");
	expect(describeSource(t, "   ")).toBeNull();
});

test("sourceDisplayName names the package a human would", () => {
	expect(sourceDisplayName("npm:@acme/pi-jira@1.4.2")).toBe("@acme/pi-jira");
	expect(sourceDisplayName("git:github.com/acme/pi-tools@v2")).toBe("pi-tools");
	expect(sourceDisplayName("https://github.com/acme/pi-tools.git")).toBe("pi-tools");
	expect(sourceDisplayName("/home/me/dev/my-hooks")).toBe("my-hooks");
});

function render(
	workspaceId: string | null,
	catalog: PiPackagesCatalog | null,
	step: InstallStep = { kind: "form" },
	source = "",
	{ showcaseLink = false, projectName }: { showcaseLink?: boolean; projectName?: string } = {},
) {
	return renderToStaticMarkup(
		<TooltipProvider>
			<InstallPackageBody
				step={step}
				source={source}
				scope="user"
				catalog={catalog}
				workspaceId={workspaceId}
				projectName={projectName}
				showcaseLink={showcaseLink}
				onSourceChange={() => {}}
				onScopeChange={() => {}}
				onSubmit={() => {}}
				onCancel={() => {}}
				onBack={() => {}}
				onDone={() => {}}
				onInstallGlobally={() => {}}
			/>
		</TooltipProvider>,
	);
}

test("the form asks where it should work, names the project and shows the settings path", () => {
	const markup = render("w1", CATALOG, { kind: "form" }, "", { projectName: "sample-project" });
	expect(markup).toContain('data-step="form"');
	expect(markup).toContain('data-testid="install-package-source"');
	expect(markup).toContain("Where should it work?");
	expect(markup).toMatch(/data-testid="install-package-scope-user"[^>]*>[\s\S]*?All my projects/);
	expect(markup).toMatch(
		/data-testid="install-package-scope-project"[^>]*>[\s\S]*?Only sample-project/,
	);
	expect(markup).not.toContain("Global");
	expect(markup).not.toContain("This repository only");
	expect(markup).toMatch(/data-testid="install-package-scope" data-layout="list"/);
	const project = markup.match(
		/<button[^>]*data-testid="install-package-scope-project"[^>]*>/,
	)?.[0];
	expect(project).toBeDefined();
	expect(project).not.toMatch(/[\s"]h-32\b/);
	expect(project).not.toMatch(/\bmin-h-menu-row\b/);
	expect(project).toMatch(/\bmin-h-32\b/);
	expect(markup).toMatch(/class="[^"]*\bwrap-anywhere\b[^"]*">Only sample-project</);
	expect(render("w1", CATALOG)).toContain("Only this project");
	expect(markup).toContain(CATALOG.settingsPath);
	expect(markup).not.toContain("install-package-notice");
	expect(markup).toContain('data-testid="install-package-source-help"');
	expect(markup).toContain('aria-label="What can I paste here?"');
	expect(markup).toContain('href="https://pi.dev/packages"');
	expect(markup).not.toContain("extensions-gallery-link");
	const noDiscover = render("w1", CATALOG, { kind: "form" }, "", { showcaseLink: true });
	expect(noDiscover).toContain('href="https://thinkrail.ai/extensions/"');
	expect(noDiscover.indexOf('data-testid="extensions-gallery-link"')).toBeLessThan(
		noDiscover.indexOf('data-testid="packages-gallery-link"'),
	);
	expect(markup).toMatch(/data-testid="install-package-submit"[^>]*disabled/);
	const typed = render("w1", CATALOG, { kind: "form" }, "npm:@acme/pi-jira@1.4.2");
	expect(typed).toContain('data-testid="install-package-echo"');
	expect(typed).toContain("Install @acme/pi-jira");
});

test("without a workspace the repository scope is disabled with a reason; untrusted says so too", () => {
	const { projectSettingsPath: _projectSettingsPath, ...withoutRepository } = CATALOG;
	const noWorkspace = render(null, withoutRepository);
	expect(noWorkspace).toContain("Open a workspace to install for its repository.");
	const untrusted = render("w1", { ...CATALOG, projectTrusted: false });
	expect(untrusted).toContain("Trust this project before installing packages into its repository.");
});

test("installing, installed and failed steps", () => {
	const installing = render("w1", CATALOG, { kind: "installing", name: "@acme/pi-jira" });
	expect(installing).toContain('data-step="installing"');
	expect(installing).toContain('role="progressbar"');
	expect(installing).not.toContain("install-package-submit");

	const installed = render("w1", CATALOG, {
		kind: "installed",
		summary: {
			...SUMMARY,
			resources: [
				{
					type: "extensions",
					path: "/x/e.ts",
					displayName: "e.ts",
					enabled: true,
					tools: ["jira_search"],
					commands: ["jira"],
				},
				{ type: "skills", path: "/x/skills/triage/SKILL.md", displayName: "triage", enabled: true },
				{
					type: "prompts",
					path: "/x/prompts/standup.md",
					displayName: "standup.md",
					enabled: true,
				},
			],
		},
	});
	expect(installed).toContain("Works in all your projects.");
	expect(installed).toContain("jira_search");
	expect(installed).toContain("/jira");
	expect(installed).toContain("skill: triage");
	expect(installed).toContain("/standup");
	expect(installed).not.toContain("install-package-installed-toggle");
	expect(installed).toContain('data-testid="install-package-done"');
	const repository = { kind: "installed", summary: { ...SUMMARY, scope: "project" } } as const;
	expect(render("w1", CATALOG, repository, "", { projectName: "sample-project" })).toContain(
		"Works only in sample-project.",
	);
	expect(render("w1", CATALOG, repository)).toContain("Works only in this project.");

	const failed = render("w1", CATALOG, {
		kind: "failed",
		name: "pi-gone",
		message: "npm ERR! 404 Not Found",
		outcome: "nothingAdded",
	});
	expect(failed).toContain("npm ERR! 404 Not Found");
	expect(failed).toContain("Nothing was added to your settings.");
	expect(failed).toContain('data-testid="install-package-retry"');
	const unknown = render("w1", CATALOG, {
		kind: "failed",
		name: "x",
		message: "socket closed",
		outcome: "unknown",
	});
	expect(unknown).not.toContain("Nothing was added to your settings.");
	expect(unknown).toContain("It may have been added anyway — check the list.");
	const timedOut = render("w1", CATALOG, {
		kind: "failed",
		name: "x",
		message: "slow",
		outcome: "timedOut",
	});
	expect(timedOut).not.toContain("Nothing was added to your settings.");
	expect(timedOut).not.toContain("check the list.");
});

test("only a failure the host raised before persisting means nothing was added", () => {
	expect(installFailureOutcome(new RequestError("PACKAGE_INSTALL_FAILED", "npm ERR!"))).toBe(
		"nothingAdded",
	);
	expect(installFailureOutcome(new RequestError("PACKAGE_UNTRUSTED", "trust"))).toBe(
		"nothingAdded",
	);
	expect(installFailureOutcome(new RequestError("PACKAGE_INSTALLED_UNLISTED", "added"))).toBe(
		"unknown",
	);
	expect(installFailureOutcome(new Error("socket closed"))).toBe("unknown");
	expect(installFailureOutcome(new RequestTimeoutError("slow"))).toBe("timedOut");
});

test("an install failure says what happened and keeps npm's text as details", () => {
	const npm =
		"npm install nope --prefix /p --legacy-peer-deps --no-audit --no-fund failed with code 1:\nnpm error code E404";
	expect(installFailureText(t, new RequestError("PACKAGE_NOT_FOUND", npm))).toEqual({
		message: t("settings.packages.installDialog.failedNotFound"),
		details: npm,
	});
	expect(installFailureText(t, new RequestError("PACKAGE_REGISTRY_UNREACHABLE", npm)).message).toBe(
		"Couldn't reach the npm registry. Check your internet connection or proxy, then retry.",
	);
	expect(installFailureText(t, new RequestError("PACKAGE_INSTALL_FAILED", npm))).toEqual({
		message: "The install stopped with an error. The details say why.",
		details: npm,
	});
	expect(installFailureText(t, new RequestError("PACKAGE_OFFLINE", "pi is offline"))).toEqual({
		message: "pi is offline",
	});
	expect(installFailureText(t, new RequestTimeoutError("slow")).details).toBeUndefined();
	expect(installFailureOutcome(new RequestError("PACKAGE_NOT_FOUND", npm))).toBe("nothingAdded");
	expect(installFailureOutcome(new RequestError("PACKAGE_REGISTRY_UNREACHABLE", npm))).toBe(
		"nothingAdded",
	);
	const failed = render("w1", CATALOG, {
		kind: "failed",
		name: "nope",
		message: t("settings.packages.installDialog.failedNotFound"),
		details: npm,
		outcome: "nothingAdded",
	});
	expect(failed).toContain("npm couldn&#x27;t find this package");
	expect(failed).toContain('data-testid="install-package-error-details-toggle"');
	expect(failed).toContain('aria-expanded="false"');
	expect(failed).not.toContain("E404");
	expect(
		render("w1", CATALOG, { kind: "failed", name: "x", message: "m", outcome: "unknown" }),
	).not.toContain("install-package-error-details-toggle");
});

test("each step has its dialog title", () => {
	expect(installStepHeader(t, { kind: "form" })).toEqual({
		title: "Install from a link",
		description: "Paste a pi.dev or npm link, an npm name, a git URL or a folder.",
	});
	expect(installStepHeader(t, { kind: "installing", name: "x" }).title).toBe("Installing x…");
	expect(installStepHeader(t, { kind: "installed", summary: SUMMARY })).toEqual({
		title: "@acme/pi-jira is ready",
		description: "New chats have it now. Open chats get it after their current reply.",
	});
	expect(
		installStepHeader(t, { kind: "failed", name: "x", message: "m", outcome: "nothingAdded" }),
	).toEqual({
		title: "Couldn't install x",
	});
});

test("the echo and the display name read gallery links, pasted commands and bare names as npm", () => {
	expect(describeSource(t, "https://pi.dev/packages/@jals1212/pi-spaces")).toBe(
		"npm · @jals1212/pi-spaces",
	);
	expect(describeSource(t, "pi install npm:@jals1212/pi-spaces")).toBe("npm · @jals1212/pi-spaces");
	expect(describeSource(t, "https://www.npmjs.com/package/@jals1212/pi-spaces/v/0.4.0")).toBe(
		"npm · @jals1212/pi-spaces, pinned to 0.4.0",
	);
	expect(describeSource(t, "@jals1212/pi-spaces")).toBe("npm · @jals1212/pi-spaces");
	expect(sourceDisplayName("https://pi.dev/packages/@jals1212/pi-spaces")).toBe(
		"@jals1212/pi-spaces",
	);
	expect(describeSource(t, "./tools")).toBe("local folder or file · ./tools");
});

test("a pasted `pi install -l …` line selects the repository scope when it is available", () => {
	let scope: PiPackageScope = "user";
	let source = "";
	const render = () =>
		renderToStaticMarkup(
			<TooltipProvider>
				<InstallPackageBody
					step={{ kind: "form" }}
					source={source}
					scope={scope}
					catalog={{
						...CATALOG,
						projectTrusted: true,
						projectSettingsPath: "/repo/.pi/settings.json",
					}}
					workspaceId="w1"
					projectName="sample-project"
					showcaseLink={false}
					onSourceChange={() => {}}
					onScopeChange={() => {}}
					onSubmit={() => {}}
					onCancel={() => {}}
					onBack={() => {}}
					onDone={() => {}}
					onInstallGlobally={() => {}}
				/>
			</TooltipProvider>,
		);
	source = "pi install -l npm:@acme/pi-jira";
	if (parsePiPackageInput(source).local) scope = "project";
	expect(render()).toMatch(/data-active="true"[^>]*data-testid="install-package-scope-project"/);
	expect(render()).toContain("npm · @acme/pi-jira");
});

const PALETTE_ENTRY = {
	name: "@thinkrail/example-extension-palette",
	title: "Palette",
	description: "Colour palettes in chat.",
	enabled: true,
	tools: ["color_palette"],
	hasChildExtensions: false,
	settings: [
		{ key: "contrast", default: true, title: "Contrast ratings", description: "Add WCAG ratings." },
	],
	kind: "installed" as const,
	source: "/Users/me/palette",
	version: "0.1.0",
	state: "loaded" as const,
	web: { url: "/extensions/p/0.1.0-abc/dist/web.js" },
};

test("an installed extension says its kind and shows its tools, chat cards and own settings", () => {
	const summary = {
		...SUMMARY,
		name: PALETTE_ENTRY.name,
		resources: [],
		installed: "extension" as const,
		extension: PALETTE_ENTRY,
	};
	const markup = render("w1", CATALOG, { kind: "installed", summary });
	expect(markup).toContain('data-kind="extension"');
	expect(markup).toContain("A ThinkRail extension");
	expect(markup).toContain("color_palette");
	expect(markup).toContain('data-testid="install-package-cards"');
	expect(markup).toContain("Contrast ratings");
	expect(markup).toContain("Add WCAG ratings.");
	expect(markup).not.toContain("install-package-applies");
	expect(installStepHeader(t, { kind: "installed", summary }).title).toBe("Palette is ready");
	const plain = render("w1", CATALOG, {
		kind: "installed",
		summary: { ...SUMMARY, installed: "package" },
	});
	expect(plain).toContain('data-kind="package"');
	expect(plain).toContain("A pi package.");
	const bare = render("w1", CATALOG, {
		kind: "installed",
		summary: { ...SUMMARY, resources: [], installed: "extension" },
	});
	expect(bare).toContain('data-kind="extension"');
});

test("a repository-scope extension offers to install globally instead of a dead end", () => {
	const markup = render("w1", CATALOG, { kind: "scopeUnsupported", name: "Palette" });
	expect(markup).toContain('data-testid="install-package-scope-unsupported"');
	expect(markup).toContain("Extensions install for you");
	expect(markup).toMatch(
		/data-testid="install-package-install-globally"[^>]*>Install for all my projects/,
	);
	expect(markup).toContain('data-testid="install-package-back"');
	expect(installStepHeader(t, { kind: "scopeUnsupported", name: "Palette" }).title).toBe(
		"Palette installs for you only",
	);
});

test("a Discover preset opens at the confirm step with what it adds, its source and the trust statement", () => {
	const preset = {
		source: "npm:thinkrail-ext-weather",
		title: "Weather",
		version: "1.2.0",
		author: "Jane Doe",
		description: "Forecasts in chat.",
		halves: ["server", "web"] as const,
	};
	const markup = render(null, CATALOG, { kind: "confirm", preset });
	expect(markup).toContain('data-step="confirm"');
	expect(markup).toMatch(
		/data-testid="install-package-confirm-adds"[^>]*>Adds agent features · chat cards</,
	);
	expect(markup.indexOf("install-package-confirm-adds")).toBeLessThan(
		markup.indexOf('data-testid="install-package-confirm"'),
	);
	expect(markup).toContain("npm:thinkrail-ext-weather");
	expect(markup).toMatch(/data-testid="install-package-confirm-trust"[^>]*data-variant="warning"/);
	expect(markup).toContain("runs code on this machine");
	expect(markup).toContain('data-testid="install-package-confirm"');
	expect(markup).not.toContain("install-package-scope");
	expect(markup).not.toContain("gallery-link");
	expect(installStepHeader(t, { kind: "confirm", preset })).toEqual({
		title: "Install Weather?",
		description: "by Jane Doe · v1.2.0",
	});
	const bare = { source: "npm:x", title: "X" };
	expect(render(null, CATALOG, { kind: "confirm", preset: bare })).not.toContain(
		"install-package-confirm-adds",
	);
	expect(installStepHeader(t, { kind: "confirm", preset: bare }).description).toBe(
		"From the community catalog",
	);
});
