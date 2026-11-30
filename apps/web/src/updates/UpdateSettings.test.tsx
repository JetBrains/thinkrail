import { expect, test } from "bun:test";
import type { ForkUpdateState, HostUpdateNotice, NativeUpdateState } from "@thinkrail/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateReadyButton } from "./UpdateReadyButton";
import { UpdateSettings } from "./UpdateSettings";
import type { NativeUpdateRequestError, UpdatesController } from "./useUpdates";

function nativeState(
	status: NativeUpdateState["status"],
	overrides: Partial<NativeUpdateState> = {},
): NativeUpdateState {
	return {
		revision: 4,
		status,
		version: "0.1.0-nightly.45",
		channel: "canary",
		availableVersion: null,
		progress: null,
		error: null,
		failedPhase: null,
		installStep: null,
		log: [],
		lastInstall: null,
		...overrides,
	};
}

function hostNotice(status?: HostUpdateNotice["status"]): HostUpdateNotice {
	return {
		currentVersion: "0.1.0",
		channel: "stable",
		availableVersion: "0.2.0",
		...(status ? { status } : {}),
	};
}

function nativeUpdates(
	state: NativeUpdateState,
	requestError: NativeUpdateRequestError | null = null,
): UpdatesController {
	return {
		source: "native",
		state,
		requestError,
		checkForUpdates: () => {},
		downloadUpdate: () => {},
		restartToUpdate: () => {},
		dismissInstallResult: () => {},
	};
}

test("native errors keep a fork release-page fallback", () => {
	const markup = render(
		nativeUpdates(
			nativeState("error", {
				version: "1.2.3.abcdef01",
				availableVersion: "1.2.4.abcdef02",
				error: "interrupted",
				failedPhase: "download",
				automaticDownload: true,
			}),
		),
	);
	expect(markup).toContain('data-testid="update-release-fallback"');
	expect(markup).toContain("downloads and prepares updates automatically");
	expect(markup).toContain(
		"https://github.com/caozisheng/oh-my-thinkrail/releases/tag/v1.2.4.abcdef02",
	);
});

function hostUpdates(
	state: HostUpdateNotice,
	canRun = false,
	requestFailed = false,
): UpdatesController {
	return { source: "host", state, canRun, requestFailed, runUpdate: () => {} };
}

function render(updates: UpdatesController): string {
	return renderToStaticMarkup(<UpdateSettings updates={updates} />);
}

function renderAffordance(updates: UpdatesController): string {
	return renderToStaticMarkup(<UpdateReadyButton updates={updates} onOpen={() => {}} />);
}

test("idle native updates describe checks without claiming automatic downloads", () => {
	const markup = render(nativeUpdates(nativeState("idle")));
	expect(markup).toContain("ThinkRail is up to date");
	expect(markup).toContain("checks for new releases in the background");
	expect(markup).toContain("Downloads and installation begin only when you choose them");
	expect(markup).toContain("Check for Updates");
	expect(markup).not.toContain("downloads updates in the background");
});

test("available native update exposes Download with nightly public identity", () => {
	const markup = render(
		nativeUpdates(nativeState("available", { availableVersion: "0.1.0-nightly.46" })),
	);
	expect(markup).toContain("ThinkRail 0.1.0-nightly.46 is available");
	expect(markup).toContain('data-testid="update-download"');
	expect(markup).toContain("Download");
	expect(markup).toContain("Version 0.1.0-nightly.45 · nightly channel");
	expect(markup).not.toContain("canary channel");
	expect(markup.toLowerCase()).not.toContain("cryptograph");
	expect(markup.toLowerCase()).not.toContain("verified");
});

test("stable native updates keep their public channel identity", () => {
	const markup = render(
		nativeUpdates(
			nativeState("available", {
				version: "0.1.1",
				channel: "stable",
				availableVersion: "0.1.2",
			}),
		),
	);
	expect(markup).toContain("ThinkRail 0.1.2 is available");
	expect(markup).toContain("Version 0.1.1 · stable channel");
	expect(markup).not.toContain("nightly channel");
});

test("download transfer shows determinate progress", () => {
	const markup = render(
		nativeUpdates(
			nativeState("downloading", {
				availableVersion: "0.1.0-nightly.46",
				progress: 42,
			}),
		),
	);
	expect(markup).toContain('data-status="downloading"');
	expect(markup).toContain('value="42"');
	expect(markup).toContain("Downloading update — 42%");
	expect(markup).not.toContain('data-testid="update-download"');
});

test("preparation is a separate indeterminate native phase", () => {
	const markup = render(
		nativeUpdates(
			nativeState("preparing", {
				availableVersion: "0.1.0-nightly.46",
				progress: 100,
			}),
		),
	);
	expect(markup).toContain('data-status="preparing"');
	expect(markup).toContain("Preparing update");
	expect(markup).toContain('aria-label="Preparing update…"');
	expect(markup).not.toContain('value="100"');
	expect(markup.toLowerCase()).not.toContain("verification");
});

test("ready native update exposes Install & Restart and closing Settings as deferral", () => {
	const markup = render(
		nativeUpdates(nativeState("ready", { availableVersion: "0.1.0-nightly.46" })),
	);
	expect(markup).toContain("Install &amp; Restart");
	expect(markup).toContain("Close Settings to install later");
	expect(markup).toContain("Quitting ThinkRail normally does not install the update");
	expect(markup).not.toContain(">Later<");
	expect(markup).not.toContain("Are you sure");
});

test("installing native update remains visible without another action", () => {
	const updates = nativeUpdates(
		nativeState("installing", { availableVersion: "0.1.0-nightly.46" }),
	);
	const settings = render(updates);
	expect(settings).toContain("Installing update");
	expect(settings).not.toContain("Install &amp; Restart");
	const affordance = renderAffordance(updates);
	expect(affordance).toContain("Installing update");
});

test("native controller and request failures retry the recorded phase", () => {
	const downloadFailure = render(
		nativeUpdates(
			nativeState("error", {
				availableVersion: "0.1.0-nightly.46",
				error: "Download failed",
				failedPhase: "download",
			}),
		),
	);
	expect(downloadFailure).toContain('data-testid="update-retry"');
	expect(downloadFailure).toContain("Retry");
	expect(downloadFailure).toContain("Download failed");
	expect(downloadFailure).not.toContain('data-testid="update-download"');

	const requestFailure = render(
		nativeUpdates(nativeState("available", { availableVersion: "0.1.0-nightly.46" }), {
			action: "download",
			message: "The update request timed out",
		}),
	);
	expect(requestFailure).toContain("The update request failed");
	expect(requestFailure).toContain("The update request timed out");
	expect(requestFailure).toContain('data-testid="update-retry"');
	expect(requestFailure).not.toContain('data-testid="update-download"');
});

test("a retained ready package keeps install available beside an unrelated check retry", () => {
	const markup = render(
		nativeUpdates(
			nativeState("ready", {
				availableVersion: "0.1.0-nightly.46",
				error: "The background check failed",
				failedPhase: "check",
			}),
		),
	);
	expect(markup).toContain("The background check failed");
	expect(markup).toContain('data-testid="update-retry"');
	expect(markup).toContain("Install &amp; Restart");
});

test("the native topbar affordance covers every actionable phase with clear labels", () => {
	const cases: Array<[NativeUpdateState["status"], string]> = [
		["available", "Update available"],
		["downloading", "Downloading 42%"],
		["preparing", "Preparing update"],
		["ready", "Update ready"],
		["installing", "Installing update"],
		["error", "Update needs attention"],
	];
	for (const [status, label] of cases) {
		const markup = renderAffordance(
			nativeUpdates(
				nativeState(status, {
					availableVersion: "0.1.0-nightly.46",
					progress: status === "downloading" ? 42 : null,
					failedPhase: status === "error" ? "download" : null,
				}),
			),
		);
		expect(markup).toContain('data-testid="update-ready"');
		expect(markup).toContain('data-source="native"');
		expect(markup).toContain(label);
	}
});

test("a native request error remains discoverable from the topbar", () => {
	const markup = renderAffordance(
		nativeUpdates(nativeState("idle"), { action: "check", message: "RPC failed" }),
	);
	expect(markup).toContain("Update needs attention");
});

test("a legacy host notice keeps immutable release details and fixed machine guidance only", () => {
	const markup = render(hostUpdates(hostNotice()));
	expect(markup).toContain("ThinkRail 0.2.0 is available");
	expect(markup).toContain("Current: 0.1.0 · stable channel");
	expect(markup).toContain("Available: 0.2.0");
	expect(markup).toContain("thinkrail update");
	expect(markup).toContain("on the machine running the host, then restart ThinkRail");
	expect(markup).toContain('data-source="host"');
	expect(markup).not.toContain("Check for Updates");
	expect(markup).not.toContain("Retry");
	expect(markup).not.toContain("Download");
	expect(markup).not.toContain("Install &amp; Restart");
	expect(markup).not.toContain("<progress");
});

test("a legacy host notice still exposes guidance and the shared available affordance", () => {
	const markup = renderAffordance(hostUpdates(hostNotice()));
	expect(markup).toContain('data-testid="update-ready"');
	expect(markup).toContain('data-source="host"');
	expect(markup).toContain('data-status="legacy"');
	expect(markup).toContain("Update available");
	expect(markup).toContain("ThinkRail 0.2.0 is available");
});

test("a current host offers Run Update only for available state", () => {
	const markup = render(hostUpdates(hostNotice("available"), true));
	expect(markup).toContain('data-status="available"');
	expect(markup).toContain('data-testid="update-run-host"');
	expect(markup).toContain("Run Update");
	expect(markup).not.toContain("thinkrail update");
	expect(markup).not.toContain('data-testid="update-retry"');
});

test("a running host update shows indeterminate progress without another action", () => {
	const updates = hostUpdates(hostNotice("running"), true);
	const markup = render(updates);
	expect(markup).toContain('data-status="running"');
	expect(markup).toContain("Updating ThinkRail to 0.2.0");
	expect(markup).toContain('aria-label="Running update…"');
	expect(markup).toContain("<progress");
	expect(markup).not.toContain('value="');
	expect(markup).not.toContain("Run Update");
	expect(renderAffordance(updates)).toContain("Updating host");
});

test("a succeeded host update latches manual restart guidance", () => {
	const updates = hostUpdates(hostNotice("succeeded"), true);
	const markup = render(updates);
	expect(markup).toContain('data-status="succeeded"');
	expect(markup).toContain("ThinkRail 0.2.0 was installed");
	expect(markup).toContain('data-testid="update-host-restart-guidance"');
	expect(markup).toContain("Restart the ThinkRail host manually");
	expect(markup).not.toContain("thinkrail update");
	expect(markup).not.toContain("Run Update");
	expect(renderAffordance(updates)).toContain("Restart host");
});

test("failed lifecycle and request rejection offer retry plus fixed manual fallback", () => {
	for (const updates of [
		hostUpdates(hostNotice("failed"), true),
		hostUpdates(hostNotice("available"), true, true),
	]) {
		const markup = render(updates);
		expect(markup).toContain("The host update couldn&#x27;t be completed");
		expect(markup).toContain('data-testid="update-retry"');
		expect(markup).toContain("Retry");
		expect(markup).toContain("thinkrail update");
		expect(markup).not.toContain("private server diagnostic");
		expect(renderAffordance(updates)).toContain("Update failed");
	}
});

test("a failed last install explains its cause in Settings and keeps the topbar chip", () => {
	const failedInstall = {
		outcome: "failed",
		fromVersion: "0.1.0-nightly.45",
		toVersion: "0.1.0-nightly.46",
		failedStep: "swapping",
		detail: "AccessDenied",
		log: [],
	} as const;
	const state = nativeState("ready", {
		availableVersion: "0.1.0-nightly.46",
		lastInstall: failedInstall,
	});
	const markup = render(nativeUpdates(state));
	expect(markup).toContain("update-last-install");
	expect(markup).toContain("Another program is using ThinkRail&#x27;s install folder");
	expect(markup).toContain("Install &amp; Restart");
	const chip = renderAffordance(nativeUpdates(state));
	expect(chip).toContain("Update didn&#x27;t install");
	const installed = renderAffordance(
		nativeUpdates(
			nativeState("idle", {
				lastInstall: { ...failedInstall, outcome: "installed", failedStep: null, detail: null },
			}),
		),
	);
	expect(installed).toBe("");
});

function forkState(
	status: ForkUpdateState["status"],
	overrides: Partial<ForkUpdateState> = {},
): ForkUpdateState {
	return {
		revision: 3,
		status,
		version: "0.3.0.aaaaaaaa",
		availableVersion: null,
		...overrides,
	};
}

function forkUpdates(state: ForkUpdateState, calls: string[] = []): UpdatesController {
	return {
		source: "fork",
		state,
		checkNow: () => calls.push("checkNow"),
		openReleases: () => calls.push("openReleases"),
	};
}

test("an idle fork advisory offers a manual re-check and no install action", () => {
	const markup = render(forkUpdates(forkState("idle")));
	expect(markup).toContain("ThinkRail is up to date");
	expect(markup).toContain("checks the GitHub releases page in the background");
	expect(markup).toContain('data-testid="fork-update-check"');
	expect(markup).toContain("Check again");
	expect(markup).not.toContain('data-testid="fork-update-open-releases"');
	expect(markup).not.toContain("Install &amp; Restart");
	expect(markup).toContain("Current: 0.3.0.aaaaaaaa");
	expect(renderAffordance(forkUpdates(forkState("idle")))).toBe("");
});

test("an available fork release points at its release page and raises the topbar chip", () => {
	const markup = render(
		forkUpdates(forkState("available", { availableVersion: "0.3.1.bbbbbbbb" })),
	);
	expect(markup).toContain("ThinkRail 0.3.1.bbbbbbbb is available");
	expect(markup).toContain("Download it from the GitHub releases page");
	expect(markup).toContain('data-testid="fork-update-open-releases"');
	expect(markup).toContain("Open releases page");
	expect(markup).toContain("Available: 0.3.1.bbbbbbbb");
	const chip = renderAffordance(
		forkUpdates(
			forkState("available", {
				availableVersion: "0.3.1.bbbbbbbb",
			}),
		),
	);
	expect(chip).toContain("Update available");
	expect(chip).toContain('data-source="fork"');
	expect(chip).toContain("ThinkRail 0.3.1.bbbbbbbb is available");
});

test("a running fork check disables the re-check action", () => {
	const markup = render(forkUpdates(forkState("checking")));
	expect(markup).toContain("Checking for updates");
	expect(markup).toContain("disabled");
	expect(markup).toContain("Checking…");
});

test("Updates is a Settings page with one catalog row whose extra actions are its sides", () => {
	const idle = render(nativeUpdates(nativeState("idle")));
	expect(idle).toMatch(/<h2[^>]*>Updates<\/h2>/);
	expect(idle).toContain(">Software updates</h3>");
	expect(idle).toContain('data-setting-row="software-updates"');
	expect(idle).toContain('data-setting-id="software-updates"');
	expect(idle).toMatch(/<button[^>]*data-size="m"[^>]*tabindex="0"[^>]*data-testid="update-check"/);

	const retained = render(
		nativeUpdates(
			nativeState("ready", {
				availableVersion: "0.1.0-nightly.46",
				error: "The background check failed",
				failedPhase: "check",
			}),
		),
	);
	const buttons = retained.match(/<button\b[^>]*>/g) ?? [];
	expect(buttons).toHaveLength(2);
	expect(buttons[0]).toContain('data-testid="update-retry"');
	expect(buttons[1]).toContain('data-testid="update-restart"');
	expect(retained).toMatch(
		/data-setting-control=""[^>]*><button[^>]*data-testid="update-retry"[\s\S]*<\/div><button[^>]*data-testid="update-restart"/,
	);
	expect(buttons.every((button) => button.includes('data-size="m"'))).toBe(true);
});
